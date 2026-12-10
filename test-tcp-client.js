const net = require('net');
const c = net.createConnection({port: 5175, host: '127.0.0.1'}, () => {
  console.log('connected');
  c.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n');
  c.on('data', d => {
    console.log('data:', d.toString());
    c.end();
    process.exit(0);
  });
  c.on('error', e => {
    console.log('error:', e.message);
    process.exit(1);
  });
});
setTimeout(() => { console.log('timeout'); process.exit(1); }, 5000);