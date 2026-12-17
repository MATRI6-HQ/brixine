# gunicorn settings for Render. Render sets $PORT.
import os

bind = f"0.0.0.0:{os.environ.get('PORT', '10000')}"
worker_class = "gthread"
workers = int(os.environ.get("WEB_CONCURRENCY", "2"))
threads = int(os.environ.get("GUNICORN_THREADS", "8"))
# Reading a plan with a vision model can take a few minutes; uploads can be 25 MB.
timeout = 300
graceful_timeout = 30
keepalive = 5
limit_request_field_size = 16384
accesslog = "-"
access_log_format = '%(t)s %(m)s %(s)s %(B)s %(D)sus'
errorlog = "-"
forwarded_allow_ips = "*"
