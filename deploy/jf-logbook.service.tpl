[Unit]
Description=JF Server Room Inspection Logbook (FastAPI + SQLite)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User={{RUN_USER}}
Group={{RUN_GROUP}}
WorkingDirectory={{INSTALL_DIR}}
Environment=TZ=Asia/Shanghai
Environment=JF_HOST={{HOST}}
Environment=JF_PORT={{PORT}}
Environment=JF_DATA_DIR={{DATA_DIR}}
EnvironmentFile=-{{INSTALL_DIR}}/.env
ExecStart={{INSTALL_DIR}}/run.sh
Restart=always
RestartSec=3
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectControlGroups=true
ProtectKernelModules=true
ProtectKernelTunables=true
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target

