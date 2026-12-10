import * as http from 'http';
import * as child_process from 'child_process';
import * as path from 'path';

// Configuration - will be received from parent process
let CONFIG: any = {
  nim: {
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    model: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    apiKey: process.env.NVIDIA_API_KEY || 'YOUR_API_KEY_HERE',
    maxTokens: 4096,
    temperature: 0.7,
    topP: 0.95,
  },
  google: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-4-hydrogen',
    apiKey: process.env.GOOGLE_AI_API_KEY || 'YOUR_GOOGLE_AI_API_KEY_HERE',
    maxTokens: 4096,
    temperature: 0.7,
    topP: 0.95,
  },
};

// PDF state (in-memory)
interface PDFChunk {
  text: string;
  page: number;
  index: number;
}

interface PDFState {
  chunks: PDFChunk[];
  filename: string;
  pages: number;
  totalChars: number;
  uploadedAt: number;
}

let pdfState: PDFState | null = null;

const CHUNK_SIZE = 1500;
const CHUNK_OVERLAP = 200;
const MAX_CONTEXT_CHUNKS = 5;

// Vision model sets
const VISION_MODELS = new Set<string>([
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'mistralai/mistral-large-4-1t-a52b',
  'moonshotai/kimi-k3.1-pro',
]);
const DEFAULT_VISION_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
const FALLBACK_VISION_MODEL = 'nvidia/nemotron-3.5-lightning-30b-a3b';

const GOOGLE_VISION_MODELS = new Set([
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
  'gemini-1.5-pro',
  'gemini-1.5-flash',
  'gemini-1.5-flash-8b',
  'gemini-1.0-pro-vision',
]);
const GOOGLE_DEFAULT_VISION_MODEL = 'gemini-2.5-flash';

let googleModelCache: { models: string[]; visionModels: string[]; fetchedAt: number } | null = null;
const GOOGLE_MODEL_CACHE_TTL = 60 * 60 * 1000;

// Send message to parent (Electron main process)
function sendToParent(event: string, data: any) {
  process.send?.({ event, data });
}

// Receive config from parent
process.on('message', (msg: any) => {
  if (msg?.type === 'config') {
    CONFIG = { ...CONFIG, ...msg.config };
    console.log('[HTTP] Config updated');
  }
});

// Chunk text for PDF RAG
function chunkText(text: string, page: number): PDFChunk[] {
  const chunks: PDFChunk[] = [];
  const content = text.trim();
  if (content.length === 0) return chunks;

  if (content.length <= CHUNK_SIZE) {
    if (content.length > 100) {
      chunks.push({ text: content, page, index: 0 });
    }
    return chunks;
  }

  let start = 0;
  while (start < content.length) {
    const end = Math.min(start + CHUNK_SIZE, content.length);
    const piece = content.slice(start, end);
    if (piece.length > 100) {
      chunks.push({ text: piece, page, index: chunks.length });
    }
    if (end >= content.length) break;
    start = end - CHUNK_OVERLAP;
  }
  return chunks;
}

function findRelevantChunks(query: string, maxChunks = 5): PDFChunk[] {
  if (!pdfState || pdfState.chunks.length === 0) return [];
  const queryWords = query.toLowerCase().split(/\s+/).filter(w => w.length > 2);
  if (queryWords.length === 0) return [];

  const scored = pdfState.chunks.map(chunk => {
    const text = chunk.text.toLowerCase();
    let score = 0;
    for (const word of queryWords) {
      const matches = text.split(word).length - 1;
      score += matches;
    }
    return { chunk, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, maxChunks).filter(s => s.score > 0).map(s => s.chunk);
}

function getPDFStatus() {
  if (!pdfState) return { loaded: false };
  return {
    loaded: true,
    filename: pdfState.filename,
    pages: pdfState.pages,
    chunks: pdfState.chunks.length,
    totalChars: pdfState.totalChars,
    uploadedAt: pdfState.uploadedAt,
  };
}

function handlePDFUpload(pages: { page: number; text: string }[], filename: string) {
  try {
    const chunks: PDFChunk[] = [];
    for (const { page, text } of pages) {
      const pageChunks = chunkText(text, page);
      chunks.push(...pageChunks);
    }
    pdfState = {
      chunks,
      filename,
      pages: pages.length,
      totalChars: pages.reduce((sum, p) => sum + p.text.length, 0),
      uploadedAt: Date.now(),
    };
    console.log(`[HTTP] Stored ${pages.length} pages, ${chunks.length} chunks`);
    return { success: true, state: getPDFStatus() };
  } catch (e: any) {
    console.error('[HTTP] Upload failed:', e.message);
    return { success: false, error: e.message };
  }
}

function clearPDF() {
  pdfState = null;
  console.log('[HTTP] PDF cleared');
  return { success: true };
}

// Google models fetch
async function fetchGoogleModels(apiKey: string) {
  if (googleModelCache && Date.now() - googleModelCache.fetchedAt < GOOGLE_MODEL_CACHE_TTL) {
    return { models: googleModelCache.models, visionModels: googleModelCache.visionModels };
  }
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const allModels: string[] = [];
    const visionModels: string[] = [];
    for (const m of data.models || []) {
      const baseId = m.baseModelId || m.name?.replace('models/', '');
      if (!baseId) continue;
      allModels.push(baseId);
      const methods = m.supportedGenerationMethods || [];
      if (methods.includes('generateContent')) {
        const isVision = !baseId.includes('embedding') && 
                         !baseId.includes('gemma') && 
                         !baseId.includes('lyria') && 
                         !baseId.includes('veo') && 
                         !baseId.includes('imagen') && 
                         !baseId.includes('transcribe') && 
                         !baseId.includes('tts');
        if (isVision) visionModels.push(baseId);
      }
    }
    googleModelCache = { models: allModels, visionModels, fetchedAt: Date.now() };
    console.log(`[HTTP] Fetched ${allModels.length} Google models, ${visionModels.length} vision-capable`);
    return { models: allModels, visionModels };
  } catch (e: any) {
    console.log('[HTTP] Google model fetch failed:', e.message);
    return { models: Array.from(GOOGLE_VISION_MODELS), visionModels: Array.from(GOOGLE_VISION_MODELS) };
  }
}

// NVIDIA NIM API call
async function callNimApi(prompt: string, imageBase64?: string, imageType?: string, attempt = 0): Promise<string> {
  const { nim } = CONFIG;
  if (nim.apiKey === 'YOUR_API_KEY_HERE') {
    return '⚠️ NVIDIA API key not set. Get free key at: https://build.nvidia.com/explore/discover';
  }

  const isVisionModel = VISION_MODELS.has(nim.model);
  let effectiveModel = imageBase64 && !isVisionModel ? DEFAULT_VISION_MODEL : nim.model;
  if (attempt > 0 && imageBase64) effectiveModel = FALLBACK_VISION_MODEL;
  if (imageBase64 && !isVisionModel && attempt === 0) {
    console.log(`[HTTP] Image request — using vision model ${effectiveModel}`);
  }
  if (attempt > 0) {
    console.log(`[HTTP] Retry ${attempt} — using fallback model ${effectiveModel}`);
  }

  const relevantChunks = findRelevantChunks(prompt);
  let systemPrompt =
    'You are a fast, accurate assistant. Read the question (and image, if any) carefully and answer it directly. ' +
    'Start with the final answer, then a brief explanation. Be concise and correct. ' +
    'Use plain text: do not use LaTeX, Markdown code fences, or heavy formatting. ' +
    'For multiple-choice questions, state the correct option letter and its text.';

  if (relevantChunks.length > 0) {
    const context = relevantChunks.map(c => `[Page ${c.page}] ${c.text}`).join('\n\n---\n\n');
    systemPrompt += `\n\nUse the following reference material from the uploaded PDF to answer:\n\n${context}\n\nIf the question is not covered by the reference material, say so and answer from general knowledge.`;
  }

  const messages: any[] = [{ role: 'system', content: systemPrompt }];

  if (imageBase64) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: prompt || 'Read the question in this image and answer it.' },
        { type: 'image_url', image_url: { url: imageBase64 } }
      ]
    });
  } else {
    messages.push({ role: 'user', content: prompt });
  }

  try {
    const response = await fetch(`${nim.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${nim.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: effectiveModel,
        messages,
        max_tokens: nim.maxTokens,
        temperature: nim.temperature,
        top_p: nim.topP,
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      if (attempt === 0 && (response.status === 503 || response.status === 504 || response.status === 429)) {
        console.log(`[HTTP] NIM ${response.status} — retrying with fallback...`);
        return callNimApi(prompt, imageBase64, imageType, 1);
      }
      throw new Error(`NIM API ${response.status}: ${errText}`);
    }

    const data = await response.json();
    const choice = data.choices?.[0];
    const content = (choice?.message?.content || '').trim();

    if (!content) {
      console.log(`[HTTP] Empty content from ${effectiveModel} (finish=${choice?.finish_reason})`);
      return choice?.finish_reason === 'length'
        ? '⚠️ The model ran out of tokens. Try a shorter question.'
        : '⚠️ The model returned an empty response. Try again.';
    }

    console.log(`[HTTP] NIM ${effectiveModel} → ${content.length} chars (finish=${choice?.finish_reason})`);
    return content;
  } catch (error: any) {
    if (attempt === 0 && (error.code === 'ETIMEDOUT' || error.code === 'ECONNRESET' || error.message.includes('timeout'))) {
      console.log(`[HTTP] NIM network error — retrying with fallback...`);
      return callNimApi(prompt, imageBase64, imageType, 1);
    }
    console.log('[HTTP] NIM Error:', error.message);
    return `Error: ${error.message}`;
  }
}

// Google AI API call
async function callGoogleAi(prompt: string, imageBase64?: string, imageType?: string, attempt = 0): Promise<string> {
  const { google } = CONFIG;
  if (google.apiKey === 'YOUR_GOOGLE_AI_API_KEY_HERE') {
    return '⚠️ Google AI API key not set. Get free key at: https://aistudio.google.com/apikey';
  }

  const { visionModels } = await fetchGoogleModels(google.apiKey);
  let effectiveModel = google.model;
  const isVisionModel = visionModels.includes(google.model);
  if (imageBase64 && !isVisionModel) {
    effectiveModel = visionModels[0] || GOOGLE_DEFAULT_VISION_MODEL;
    console.log(`[HTTP] Image request — using vision model ${effectiveModel}`);
  }
  if (attempt > 0) {
    const fallback = visionModels.find(m => m !== effectiveModel) || GOOGLE_DEFAULT_VISION_MODEL;
    effectiveModel = fallback;
    console.log(`[HTTP] Google retry ${attempt} — using fallback model ${effectiveModel}`);
  }

  const relevantChunks = findRelevantChunks(prompt);
  let systemPrompt =
    'You are a fast, accurate assistant. Read the question (and image, if any) carefully and answer it directly. ' +
    'Start with the final answer, then a brief explanation. Be concise and correct. ' +
    'Use plain text: do not use LaTeX, Markdown code fences, or heavy formatting. ' +
    'For multiple-choice questions, state the correct option letter and its text.';

  if (relevantChunks.length > 0) {
    const context = relevantChunks.map(c => `[Page ${c.page}] ${c.text}`).join('\n\n---\n\n');
    systemPrompt += `\n\nUse the following reference material from the uploaded PDF to answer:\n\n${context}\n\nIf the question is not covered by the reference material, say so and answer from general knowledge.`;
  }

  const contents = [];
  if (systemPrompt) {
    contents.push({ role: 'user', parts: [{ text: systemPrompt }] });
    contents.push({ role: 'model', parts: [{ text: 'Understood. I will answer concisely and accurately.' }] });
  }

  const userParts: any[] = [{ text: prompt || 'Read the question in this image and answer it.' }];
  if (imageBase64) {
    const mimeType = imageType || 'image/jpeg';
    const base64Data = imageBase64.replace(/^data:image\/[a-z]+;base64,/, '');
    userParts.push({ inline_data: { mime_type: mimeType, data: base64Data } });
  }
  contents.push({ role: 'user', parts: userParts });

  try {
    const response = await fetch(`${google.baseUrl}/models/${effectiveModel}:generateContent?key=${google.apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents,
        generationConfig: {
          maxOutputTokens: google.maxTokens,
          temperature: google.temperature,
          topP: google.topP,
        },
      }),
    });

    if (!response.ok) {
      const errText = await response.text();
      if (attempt === 0 && (response.status === 503 || response.status === 504 || response.status === 429)) {
        console.log(`[HTTP] Google ${response.status} — retrying with fallback...`);
        return callGoogleAi(prompt, imageBase64, imageType, 1);
      }
      throw new Error(`Google AI API ${response.status}: ${errText}`);
    }

    const data = await response.json();
    const content = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';

    if (!content) {
      console.log(`[HTTP] Empty content from ${effectiveModel}`);
      return '⚠️ The model returned an empty response. Try again.';
    }

    console.log(`[HTTP] Google ${effectiveModel} → ${content.length} chars`);
    return content;
  } catch (error: any) {
    if (attempt === 0 && (error.code === 'ETIMEDOUT' || error.code === 'ECONNRESET' || error.message.includes('timeout'))) {
      console.log(`[HTTP] Google network error — retrying with fallback...`);
      return callGoogleAi(prompt, imageBase64, imageType, 1);
    }
    console.log('[HTTP] Google Error:', error.message);
    return `Error: ${error.message}`;
  }
}

async function callAiApi(prompt: string, imageBase64?: string, imageType?: string, attempt = 0): Promise<string> {
  const selectedModel = CONFIG.nim.model;
  const isGoogleModel = selectedModel.startsWith('gemini-') || selectedModel.startsWith('google/');
  
  if (isGoogleModel) {
    const originalModel = CONFIG.google.model;
    CONFIG.google.model = selectedModel;
    const result = await callGoogleAi(prompt, imageBase64, imageType, attempt);
    CONFIG.google.model = originalModel;
    return result;
  } else {
    return callNimApi(prompt, imageBase64, imageType, attempt);
  }
}

// HTTP server
const MAX_BODY_BYTES = 25 * 1024 * 1024;

// Pending requests waiting for main process response
const pendingRequests = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
let requestId = 0;

function sendToMain(event: string, data: any): Promise<any> {
  const id = ++requestId;
  return new Promise((resolve, reject) => {
    pendingRequests.set(id, { resolve, reject });
    process.send?.({ event, data, requestId: id });
    // Timeout after 10 seconds
    setTimeout(() => {
      if (pendingRequests.has(id)) {
        pendingRequests.delete(id);
        reject(new Error('Main process response timeout'));
      }
    }, 10000);
  });
}

// Handle responses from main process
process.on('message', (msg: any) => {
  if (msg?.type === 'config') {
    CONFIG = { ...CONFIG, ...msg.config };
    console.log('[HTTP] Config updated');
  } else if (msg?.type === 'response' && msg.requestId) {
    const pending = pendingRequests.get(msg.requestId);
    if (pending) {
      pendingRequests.delete(msg.requestId);
      if (msg.error) {
        pending.reject(new Error(msg.error));
      } else {
        pending.resolve(msg.data);
      }
    }
  }
});

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || '', `http://localhost:5173`);
  const pathname = url.pathname;

  let body = '';
  let received = 0;

  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > MAX_BODY_BYTES) {
      res.writeHead(413);
      res.end(JSON.stringify({ success: false, error: 'Request body too large' }));
      req.destroy();
      return;
    }
    body += chunk;
  });

  req.on('end', async () => {
    try {
      const data = body ? JSON.parse(body) : {};
      let result: any = { success: false, error: 'Not found' };

      switch (pathname) {
        case '/api/status': {
          // Forward to main process for full status
          try {
            const mainStatus = await sendToMain('get-status', {});
            result = { success: true, ...mainStatus };
          } catch (e: any) {
            result = { success: false, error: e.message };
          }
          break;
        }

        case '/api/model':
          if (req.method === 'GET') {
            result = { success: true, model: CONFIG.nim.model };
          } else {
            CONFIG.nim.model = data.model || CONFIG.nim.model;
            // Notify main process of model change
            process.send?.({ type: 'config', config: { nim: { ...CONFIG.nim, model: CONFIG.nim.model } } });
            result = { success: true, model: CONFIG.nim.model };
          }
          break;

        case '/api/overlay/toggle':
          try {
            result = await sendToMain('overlay:toggle', {});
          } catch (e: any) {
            result = { success: false, error: e.message };
          }
          break;

        case '/api/overlay/ghost':
          try {
            result = await sendToMain('overlay:ghost', { enabled: data.enabled });
          } catch (e: any) {
            result = { success: false, error: e.message };
          }
          break;

        case '/api/overlay/auto-show':
          try {
            result = await sendToMain('overlay:auto-show', { enabled: data.enabled });
          } catch (e: any) {
            result = { success: false, error: e.message };
          }
          break;

        case '/api/overlay/stealth':
          try {
            result = await sendToMain('overlay:stealth', { enabled: data.enabled });
          } catch (e: any) {
            result = { success: false, error: e.message };
          }
          break;

        case '/api/quit':
          try {
            result = await sendToMain('app:quit', {});
          } catch (e: any) {
            result = { success: false, error: e.message };
          }
          break;

        case '/api/debug/ai-chat':
          if (data.imageBase64) {
            const response = await callAiApi(data.prompt || 'What do you see? Be brief.', data.imageBase64, data.imageType || 'image/png');
            result = { success: true, response };
          } else {
            result = { success: false, error: 'imageBase64 required' };
          }
          break;

        case '/api/pdf/upload':
          if (req.method !== 'POST') {
            result = { success: false, error: 'POST required' };
            break;
          }
          if (!Array.isArray(data.pages) || !data.filename) {
            result = { success: false, error: 'pages and filename required' };
            break;
          }
          try {
            result = handlePDFUpload(data.pages, data.filename);
          } catch (e: any) {
            result = { success: false, error: e.message };
          }
          break;

        case '/api/pdf/status':
          result = { success: true, ...getPDFStatus() };
          break;

        case '/api/pdf/clear':
          clearPDF();
          result = { success: true, message: 'PDF cleared' };
          break;

        case '/api/pdf/test':
          if (!data.query) {
            result = { success: false, error: 'query required' };
            break;
          }
          const chunks = findRelevantChunks(data.query);
          result = { success: true, chunks: chunks.map(c => ({ page: c.page, preview: c.text.slice(0, 200) })) };
          break;

        case '/api/models/google':
          if (CONFIG.google.apiKey === 'YOUR_GOOGLE_AI_API_KEY_HERE') {
            result = { success: false, error: 'Google API key not configured' };
            break;
          }
          try {
            const { models, visionModels } = await fetchGoogleModels(CONFIG.google.apiKey);
            result = { success: true, models, visionModels, current: CONFIG.google.model };
          } catch (e: any) {
            result = { success: false, error: e.message };
          }
          break;

        default:
          res.writeHead(404);
          res.end(JSON.stringify({ success: false, error: 'Not found' }));
          return;
      }

      res.writeHead(200);
      res.end(JSON.stringify(result));
    } catch (error: any) {
      res.writeHead(500);
      res.end(JSON.stringify({ success: false, error: error.message }));
    }
  });
});

server.listen(5174, '127.0.0.1', () => {
  console.log('[HTTP] API server running on http://127.0.0.1:5174');
  sendToParent('ready', { port: 5174 });
});

server.on('error', (err) => {
  console.error('[HTTP] Server error:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('[HTTP] Unhandled rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[HTTP] Uncaught exception:', err);
});