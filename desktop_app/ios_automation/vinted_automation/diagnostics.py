"""Task-correlated, bounded diagnostic logs. Input values and page bodies are excluded."""
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path
import json
import logging
import os
import re
import sys
import threading
import time

from .driver_diagnostics import sanitized_driver_value

_context = {}
_logger = None
_directory = None


def _safe(value):
    value = sanitized_driver_value(value)
    if isinstance(value, dict):return {k:_safe(v) for k,v in value.items()}
    if isinstance(value, list):return [_safe(v) for v in value]
    if isinstance(value, str):
        if re.search(r'<(?:\?xml|XCUIElement|AppiumAUT)',value,re.I):return '[page structure omitted]'
        value=re.sub(r'[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}','[email]',value)
        value=re.sub(r'https?://[^\s"\'<>]+','[url]',value,flags=re.I)
        value=re.sub(r'(["\']).*?\1','[quoted]',value)
        value=re.sub(r'\b[A-Fa-f0-9]{32,}\b','[opaque identifier]',value)
        value=re.sub(r'(?<![A-Za-z0-9-])\d{4,8}(?![A-Za-z0-9-])','[digits]',value)
        return value if len(value)<=32768 else value[:32768]+' [truncated; original_chars='+str(len(value))+']'
    return value


def _fallback(event, **fields):
    sys.stderr.write(json.dumps({'diagnostic_event':event,**_safe(fields)},ensure_ascii=True)+'\n')


class _Handler(RotatingFileHandler):
    def handleError(self, record):
        _fallback('diagnostic_write_failed',error_type=type(sys.exc_info()[1]).__name__)


def configure(**context):
    global _context,_logger,_directory
    _context={k:v for k,v in context.items() if v is not None}
    close()
    _directory=None
    try:
        root=Path(os.environ.get('AUTOVINTED_DRIVER_LOG_DIR') or
                  (Path(os.environ['APPDATA'])/'autovinted'/'recorder'/'driver-logs' if os.name=='nt'
                   else Path.home()/'CodexData'/'vinted-automation'/'driver-logs'))
        root.mkdir(parents=True,exist_ok=True)
        _directory=str(root.resolve())
        name=str(context['run_id'])
        if not re.fullmatch(r'[0-9a-f-]{36}',name):raise ValueError('Invalid diagnostic run id')
        if _logger:
            for handler in list(_logger.handlers):handler.close();_logger.removeHandler(handler)
        _logger=logging.Logger('autovinted-driver',logging.INFO)
        handler=_Handler(root/(name+'.jsonl'),maxBytes=5*1024*1024,backupCount=2,encoding='utf-8')
        handler.setFormatter(logging.Formatter('%(message)s'))
        _logger.addHandler(handler)
        files=[]
        for p in root.glob('*.jsonl*'):
            if not re.fullmatch(r'[0-9a-f-]{36}\.jsonl(?:\.[12])?',p.name):continue
            try:
                stat=p.stat();files.append((p,stat.st_mtime,stat.st_size))
            except OSError:continue
        files.sort(key=lambda entry:entry[1]);size=sum(entry[2] for entry in files)
        for p,modified,length in files:
            age=time.time()-modified
            if age>7*86400 or size>200*1024*1024 and age>86400:
                try:p.unlink();size-=length
                except OSError as error:_fallback('diagnostic_retention_failed',error_type=type(error).__name__)
        emit('diagnostic_started',retention_days=7,file_limit_bytes=5*1024*1024)
        return str(root/(name+'.jsonl'))
    except Exception as error:
        close();_directory=None
        _fallback('diagnostic_initialization_failed',error_type=type(error).__name__)
        return None


def update_context(**fields):
    _context.update({k:v for k,v in fields.items() if v is not None})


def log_path():
    return str(Path(_directory)/(_context['run_id']+'.jsonl')) if _directory and _context.get('run_id') else None


def close():
    global _logger
    if _logger:
        for handler in list(_logger.handlers):handler.flush();handler.close();_logger.removeHandler(handler)
    _logger=None


def emit(event, **fields):
    record={'at':datetime.now(timezone.utc).isoformat(),'event':event,'pid':os.getpid(),
            'thread':threading.current_thread().name,**_context,**_safe(fields)}
    if _logger:_logger.info(json.dumps(record,ensure_ascii=True))
    else:_fallback(event,**fields)


def child_environment():
    return {'AUTOVINTED_DIAGNOSTIC_CONTEXT':json.dumps(_context),
            **({'AUTOVINTED_DRIVER_LOG_DIR':_directory} if _directory else {})}


def capture_backend(stream, backend):
    """Drain a subprocess without ever persisting unfiltered protocol payloads."""
    def read():
        try:
            for raw in iter(stream.readline,''):
                text=re.sub(r'\x1b\[[0-9;]*m','',raw).strip()
                if not text:continue
                if backend=='wda-host' and text.startswith('{'):
                    try:
                        item=json.loads(text)
                        emit('backend',backend=backend,level=item.get('level'),message=item.get('message'),
                             backend_event=item.get('event'))
                        continue
                    except ValueError:pass
                # Request/response bodies and typed element values are never retained.
                match=re.search(r'(?:-->|<--)\s+(GET|POST|DELETE|PATCH)\s+([^\s?]+)(?:\s+(\d{3}))?',text)
                if match:
                    emit('backend_http',backend=backend,method=match[1],path=match[2],
                         http_status=int(match[3]) if match[3] else None,
                         duration_ms=(re.search(r'([\d.]+)\s*ms',text) or [None,None])[1])
                elif match:=re.search(r'Proxying\s+\[(GET|POST|DELETE|PATCH)\s+([^\s\]?]+)\]',text):
                    emit('backend_proxy_started',backend=backend,method=match[1],path=match[2])
                elif match:=re.search(r'Got response with status\s+(\d{3})',text):
                    emit('backend_proxy_response',backend=backend,http_status=int(match[1]))
                elif re.search(r'error|warn|exception|timeout|timed out|stack|\bat\s+\S+\(',text,re.I):
                    # Quoted arguments and JSON tails can contain account input.
                    text=re.sub(r'(["\']).*?\1','[quoted]',text)
                    text=re.sub(r'\{.*','[structured payload omitted]',text)
                    emit('backend_error',backend=backend,message=text)
        except Exception as error:emit('backend_log_reader_failed',backend=backend,error_type=type(error).__name__)
    thread=threading.Thread(target=read,name='diagnostic-'+backend,daemon=True)
    thread.start()
    return thread
