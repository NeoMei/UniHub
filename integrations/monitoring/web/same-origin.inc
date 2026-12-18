# Only on the site whose CSP restricts connections to self. Keep origin TLS verified.
location = /api/monitoring/events {
    limit_except POST { deny all; }
    access_log off;
    client_max_body_size 4k;
    proxy_connect_timeout 2s;
    proxy_read_timeout 5s;
    proxy_next_upstream off;
    proxy_pass_request_headers off;
    proxy_set_header Host unihub.quukk.com;
    proxy_set_header Content-Type $content_type;
    proxy_ssl_server_name on;
    proxy_ssl_session_reuse off;
    proxy_ssl_name unihub.quukk.com;
    proxy_ssl_verify on;
    proxy_ssl_verify_depth 4;
    proxy_ssl_trusted_certificate /etc/pki/tls/certs/ca-bundle.crt;
    proxy_pass https://113.249.120.24:8484/api/monitoring/events;
}
