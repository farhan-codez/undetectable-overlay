const http = require('http');
const port = process.env.PORT || 5174;

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Content-Type', 'application/json');
  res.writeHead(200);
  res.end(JSON.stringify({ success: true, pid: process.pid }));
});

server.listen(port, '0.0.0.0', () => {
  console.log('[CHILD] Server listening on', port);
  process.send({ event: 'ready', port });
});

server.on('error', (err) => {
  console.error('[CHILD] Server error:', err);
});

setInterval(() => {
  console.log('[CHILD] Keep-alive, listening:', server.listening);
}, 5000);