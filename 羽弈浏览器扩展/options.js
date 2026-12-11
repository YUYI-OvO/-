const $ = (id) => document.getElementById(id);

function msg(text, kind) {
  const el = $('msg');
  el.textContent = text;
  el.className = `msg${kind ? ` ${kind}` : ''}`;
}

function send(m) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(m, (r) => {
      resolve(r || { ok: false, error: chrome.runtime.lastError?.message || '没有响应' });
    });
  });
}

async function load() {
  const cfg = await send({ type: 'config' });
  if (cfg.ok) {
    $('server').value = cfg.server;
    $('token').value = cfg.token;
  }
}

$('save').addEventListener('click', async () => {
  const server = $('server').value.trim() || 'http://127.0.0.1:43110';
  const token = $('token').value.trim();
  if (!token) {
    msg('配对码不能为空：羽弈菜单「帮助 → 浏览器扩展配对…」里复制', 'err');
    return;
  }
  const saved = await send({ type: 'save-config', server, token });
  if (!saved.ok) {
    msg('保存失败', 'err');
    return;
  }
  $('server').value = saved.server;
  const ping = await send({ type: 'ping' });
  if (ping.ok) {
    msg(`连接成功：羽弈 ${ping.version || ''} 正在运行`, 'ok');
    return;
  }
  msg('设置已保存，但连不上羽弈：确认羽弈已启动、地址和配对码没抄错', 'err');
});

$('clear').addEventListener('click', async () => {
  $('server').value = 'http://127.0.0.1:43110';
  $('token').value = '';
  await send({ type: 'save-config', server: 'http://127.0.0.1:43110', token: '' });
  msg('已清空');
});

void load();
