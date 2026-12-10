const net = require('net');
const s = net.createServer();
s.listen(5175, '0.0.0.0', () => {
  console.log('listening', s.address());
});
setInterval(() => {}, 1000);