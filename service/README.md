# WeChat JSON Exporter Service

无界面的 Windows 本地服务，供 Electron 或其他桌面应用调用。

## 安装

```powershell
py -3 -m venv .venv
.venv\Scripts\python.exe -m pip install -e .
```

## 启动 JSON Lines 服务

```powershell
.venv\Scripts\python.exe -m wechat_json_exporter
```

也可以启动安装后的命令：

```powershell
wechat-json-exporter-service
```

## 协议

通过 stdin 接收一行一个 JSON 请求，通过 stdout 返回一行一个 JSON 响应。

支持的请求：

- `{"id":"1","command":"ping"}`
- `{"id":"2","command":"discover_accounts"}`
- `{"id":"3","command":"load_account","account":"账户目录"}`
- `{"id":"4","command":"list_conversations"}`
- `{"id":"5","command":"export","conversation_id":"会话ID","output":"C:\\data\\chat.json","start":"2026-01-01","end":"2026-12-31"}`
- `{"id":"6","command":"shutdown"}`
