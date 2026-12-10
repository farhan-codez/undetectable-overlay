const net = require('net');
const s = net.createServer(c => { c.end('ok'); });
s.listen(3333, '127.0.0.1', () => { console.log('listening on 3333'); });
setInterval(() => {}, 1000);