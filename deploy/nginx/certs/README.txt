# TLS 证书存放目录（用于 Nginx HTTPS 反向代理）

请将以下两个文件放置于本目录（已被 .gitignore 忽略，不会被提交至 Git）：
- `fullchain.pem`（服务器证书链）
- `privkey.pem`（私钥文件，建议权限 `chmod 600`）

## 内网自签名证书快速生成示例（仅供内网测试/私有 CA 场景）

```bash
openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
  -keyout deploy/nginx/certs/privkey.pem \
  -out deploy/nginx/certs/fullchain.pem \
  -subj "/CN=jf-logbook.local"
chmod 600 deploy/nginx/certs/privkey.pem
```

