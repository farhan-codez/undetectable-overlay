const { app } = require('electron');
const net = require('net');

let server = null;

function startServer() {
  server = net.createServer((socket) => {
    console.log('[TCP] Connection from:', socket.remoteAddress, socket.remotePort);
    socket.write('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\n\r\n{"success":true}\r\n');
    socket.end();
  });

  server.listen(5174, '0.0.0.0', () => {
    console.log('[TCP] Server running on 0.0.0.0:5174');
    console.log('[TCP] Server address:', server.address());
  });

  server.on('error', (err) => {
    console.error('[TCP] Server error:', err);
  });

  server.on('close', () => {
    console.log('[TCP] Server closed');
  });

  server.on('listening', () => {
    console.log('[TCP] Server listening event');
  });

  setInterval(() => {
    console.log('[TCP] Keep-alive, listening:', server?.listening);
  }, 5000);
}

app.whenReady().then(() => {
  console.log('[TCP] App ready');
  startServer();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  if (server) server.close();
});