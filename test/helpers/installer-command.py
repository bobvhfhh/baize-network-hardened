#!/usr/bin/env python3
"""Capture installation commands inside disposable regression checkouts."""
import json
import os
from pathlib import Path
import sys

args = sys.argv[1:]
root = Path(os.environ['INSTALL_FIXTURE_ROOT']).resolve()
if Path.cwd().resolve() != root:
    raise SystemExit('fixture command called outside its disposable checkout')
name = Path(sys.argv[0]).name
with open(os.environ['INSTALL_FIXTURE_LOG'], 'a', encoding='utf-8') as output:
    output.write(json.dumps({
        'tool': name,
        'args': args,
        'env': {key: os.environ.get(key) for key in [
            'PANEL_IMAGE', 'PANEL_HTTPS_PORT', 'PANEL_DOMAIN', 'PANEL_ALLOWED_CIDRS',
            'COMPOSE_FILE', 'COMPOSE_PROJECT_NAME', 'COMPOSE_PROFILES', 'COMPOSE_ENV_FILES',
        ]},
    }) + '\n')

if name == 'sleep':
    raise SystemExit(0)

if name == 'curl':
    status = int(os.environ.get('FIXTURE_HTTP_STATUS', '200'))
    if os.environ.get('FIXTURE_CURL_FAIL') == 'true':
        raise SystemExit(60)
    if ('--fail' in args or '-f' in args or '--fail-with-body' in args) and status >= 400:
        raise SystemExit(22)
    body = '{"success":true,"initialized":false,"authenticated":false}'
    destination = None
    for index, arg in enumerate(args[:-1]):
        if arg in ('-o', '--output'):
            destination = args[index + 1]
    if destination and destination != '/dev/null':
        Path(destination).write_text(body, encoding='utf-8')
    if '-w' in args or '--write-out' in args:
        print(status, end='')
    elif destination is None:
        print(body)
    raise SystemExit(0)

if args == ['compose', 'version', '--short']:
    if os.environ.get('FIXTURE_COMPOSE_MISSING') == 'true':
        raise SystemExit(1)
    print(os.environ.get('FIXTURE_COMPOSE_VERSION', '2.24.4'))
elif args == ['info']:
    if os.environ.get('FIXTURE_DAEMON_FAIL') == 'true':
        raise SystemExit(1)
elif args[:1] == ['ps']:
    if os.environ.get('FIXTURE_EXISTING_CONTAINER') == 'true':
        print('existing-container')
elif args[:2] == ['volume', 'ls']:
    if os.environ.get('FIXTURE_EXISTING_VOLUME') == 'true':
        print('cloudflare-panel-hardened_panel-data')
elif args[:2] == ['network', 'ls']:
    if os.environ.get('FIXTURE_EXISTING_NETWORK') == 'true':
        print('cloudflare-panel-hardened_default')
elif args[:1] == ['build']:
    sys.stdin.buffer.read()
    if os.environ.get('FIXTURE_BUILD_FAIL') == 'true':
        raise SystemExit(1)
    image = 'sha256:' + '0123456789abcdef' * 4
    Path(args[args.index('--iidfile') + 1]).write_text(image + '\n')
elif args[:2] == ['image', 'inspect']:
    print(os.environ.get('FIXTURE_IMAGE_REVISION', os.environ['FIXTURE_REVISION']))
elif args[:1] == ['compose']:
    operations = ['config', 'up', 'cp', 'exec', 'ps', 'logs', 'stop', 'restart', 'run']
    operation = next((value for value in args[1:] if value in operations), None)
    if operation is None:
        raise SystemExit('unexpected fixture Compose invocation: ' + repr(args))
    if operation == 'config' and os.environ.get('FIXTURE_CONFIG_FAIL') == 'true':
        raise SystemExit(1)
    if operation == 'up' and os.environ.get('FIXTURE_START_FAIL') == 'true':
        raise SystemExit(1)
    if operation == 'cp':
        if os.environ.get('FIXTURE_CA_FAIL') == 'true':
            raise SystemExit(1)
        Path(args[-1]).write_text('fixture public CA\n')
    if operation == 'exec' and 'proxy' in args:
        if os.environ.get('FIXTURE_CA_READINESS_FAIL') == 'true':
            raise SystemExit(1)
    elif operation == 'exec':
        if os.environ.get('FIXTURE_TOKEN_FAIL') == 'true':
            raise SystemExit(1)
        print('fixture-once-only-token')
    if operation == 'ps':
        print('fixture panel and proxy running')
    if operation == 'logs':
        print('fixture application log')
else:
    raise SystemExit('unexpected fixture Docker invocation: ' + repr(args))
