const { app } = require('electron');
const http = require('http');

let server = null;

function startServer() {
  server = http.createServer((req, res) => {
    console.log('[TEST] Request:', req.method, req.url);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'application/json');
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
  });

  server.listen(5174, '0.0.0.0', () => {
    console.log('[TEST] Server running on http://127.0.0.1:5174');
    console.log('[TEST] Server address:', server.address());
  });

  server.on('error', (err) => {
    console.error('[TEST] Server error:', err);
  });

  server.on('close', () => {
    console.log('[TEST] Server closed');
  });

  server.on('listening', () => {
    console.log('[TEST] Server listening event');
  });

  // Keep-alive
  setInterval(() => {
    console.log('[TEST] Keep-alive, listening:', server?.listening);
  }, 5000);
}

app.whenReady().then(() => {
  console.log('[TEST] App ready');
  startServer();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  if (server) server.close();
});

// Catch unhandled errors
process.on('unhandledRejection', (reason) => {
  console.error('[TEST] Unhandled rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[TEST] Uncaught exception:', err);
});