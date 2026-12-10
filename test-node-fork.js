const { fork } = require('child_process');
const path = require('path');

const child = fork(path.join(__dirname, 'test-http-child.js'), [], {
  env: { ...process.env, PORT: '5174' }
});

child.on('message', (msg) => {
  console.log('[PARENT] Received:', msg);
});

child.on('exit', (code) => {
  console.log('[PARENT] Child exited:', code);
});

setTimeout(() => {
  console.log('[PARENT] Killing child');
  child.kill();
}, 20000);