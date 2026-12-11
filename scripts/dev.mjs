// 开发模式启动脚本：同时跑 Vite 渲染进程 + tsc 监听主进程 + Electron。
// 不用额外装 concurrently，纯 Node 实现。
import { spawn } from 'node:child_process';

const children = [];

function run(name, cmd, args, env = {}) {
  const child = spawn(cmd, args, {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, ...env },
  });
  children.push(child);
  child.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.error(`[${name}] exited with code ${code}`);
    }
  });
  return child;
}

function killAll() {
  for (const c of children) {
    try {
      c.kill();
    } catch {
      /* already dead */
    }
  }
}

process.on('SIGINT', () => {
  killAll();
  process.exit(0);
});
process.on('SIGTERM', () => {
  killAll();
  process.exit(0);
});

// 1. Vite 开发服务器（渲染进程）
run('vite', 'npx', ['vite']);
// 2. 主进程 tsc 监听编译
run('tsc', 'npx', ['tsc', '-p', 'tsconfig.node.json', '--watch']);
// 3. 等 Vite 就绪后启动 Electron
setTimeout(() => {
  run('electron', 'npx', ['electron', '.'], {
    VITE_DEV_SERVER_URL: 'http://localhost:5173',
  });
}, 2500);
