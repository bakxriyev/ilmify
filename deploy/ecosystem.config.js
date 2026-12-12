// PM2: keeps every part running, restarts it after a crash or a server reboot.
// Usage on the server (from /var/www/ilmify):  pm2 start deploy/ecosystem.config.js && pm2 save
// Sized for a 2 GB / 2-core VPS: one backend process, memory caps so one part cannot starve the rest.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

/** KEY=value lines of a .env file (the bot has no dotenv of its own). */
function envFile(file) {
  if (!fs.existsSync(file)) return {};
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

module.exports = {
  apps: [
    {
      name: 'backend',
      cwd: path.join(root, 'backend'), // uploads/ is served relative to this folder
      script: 'dist/src/main.js',
      instances: 1, // on a 4+ core server: 'max' with exec_mode 'cluster' (crons stay in instance 0)
      max_memory_restart: '600M',
      env: { NODE_ENV: 'production' },
    },
    {
      name: 'web',
      cwd: path.join(root, 'ilmify_frontend'),
      script: 'node_modules/next/dist/bin/next',
      args: 'start -p 3300 -H 127.0.0.1',
      max_memory_restart: '400M',
      env: { NODE_ENV: 'production' },
    },
    {
      name: 'admin',
      cwd: path.join(root, 'admin-page'),
      script: 'node_modules/next/dist/bin/next',
      args: 'start -p 3100 -H 127.0.0.1',
      max_memory_restart: '400M',
      env: { NODE_ENV: 'production' },
    },
    {
      name: 'bot',
      cwd: path.join(root, 'bot'),
      script: 'index.js',
      max_memory_restart: '200M',
      env: { NODE_ENV: 'production', ...envFile(path.join(root, 'bot', '.env')) }, // BACKEND_URL, SERVICE_API_KEY
    },
  ],
};
