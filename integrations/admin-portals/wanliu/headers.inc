# Add alongside the effective add_header list for the server and proxied UI.
add_header Content-Security-Policy $wanliu_frame_policy always;
add_header Vary $wanliu_vary always;
add_header Cache-Control $wanliu_cache_control always;
add_header Referrer-Policy $wanliu_referrer_policy always;
