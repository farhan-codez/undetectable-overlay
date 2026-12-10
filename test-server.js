const http = require('http');

const server = http.createServer((req, res) => {
  console.log(`[TEST] ${req.method} ${req.url}`);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.writeHead(200);
  res.end(JSON.stringify({ success: true, test: true }));
});

server.listen(5174, '127.0.0.1', () => {
  console.log('[TEST] Server running on http://127.0.0.1:5174');
});

server.on('error', (err) => {
  console.error('[TEST] Server error:', err);
});

server.on('close', () => {
  console.log('[TEST] Server closed');
});

setInterval(() => {
  console.log('[TEST] Keep-alive, listening:', server.listening);
}, 5000);