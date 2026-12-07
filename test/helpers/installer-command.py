#!/usr/bin/env python3
"""Capture installation commands inside disposable regression checkouts."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import time

args = sys.argv[1:]
root = Path(os.environ['INSTALL_FIXTURE_ROOT']).resolve()
if Path.cwd().resolve() != root:
    raise SystemExit('fixture command called outside its disposable checkout')
name = Path(sys.argv[0]).name
with open(os.environ['INSTALL_FIXTURE_LOG'], 'a', encoding='utf-8') as output:
    output.write(json.dumps({
        'tool': name,
        'args': args,
        'env': {key: os.environ.get(key) for key in set([
            'PANEL_IMAGE', 'PANEL_HTTPS_PORT', 'PANEL_DOMAIN', 'PANEL_ALLOWED_CIDRS',
            'COMPOSE_FILE', 'COMPOSE_PROJECT_NAME', 'COMPOSE_PROFILES', 'COMPOSE_ENV_FILES',
        ] + [key for key in os.environ if key.startswith('PANEL_')])},
    }) + '\n')

if name == 'sleep':
    raise SystemExit(0)

if name == 'curl':
    status = int(os.environ.get('FIXTURE_HTTP_STATUS', '200'))
    if os.environ.get('FIXTURE_CURL_SEQUENCE'):
        sequence = [int(value) for value in os.environ['FIXTURE_CURL_SEQUENCE'].split(',')]
        with open(os.environ['INSTALL_FIXTURE_LOG'], encoding='utf-8') as log:
            attempt = sum(json.loads(line)['tool'] == 'curl' for line in log)
        curl_status = sequence[min(attempt - 1, len(sequence) - 1)]
        if curl_status:
            print('000', end='')
            raise SystemExit(curl_status)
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

if args[:1] == ['build'] and os.environ.get('FIXTURE_BUILD_ENTERED'):
    Path(os.environ['FIXTURE_BUILD_ENTERED']).write_text('yes')
    deadline = time.monotonic() + 15
    while not Path(os.environ['FIXTURE_BUILD_RELEASE']).exists():
        if time.monotonic() > deadline:
            raise SystemExit('fixture build barrier timed out')
        time.sleep(0.01)

state_path = Path(os.environ.get('INSTALL_FIXTURE_STATE', os.environ['INSTALL_FIXTURE_LOG'] + '.state'))
state_lock = Path(str(state_path) + '.lock').open('a')
fcntl.flock(state_lock.fileno(), fcntl.LOCK_EX)
state = json.loads(state_path.read_text()) if state_path.exists() else {}
for key in ['volumes', 'networks', 'containers', 'images']:
    state.setdefault(key, {})
state.setdefault('events', [])


def save():
    state_path.write_text(json.dumps(state) + '\n')


def option_values(flag):
    return [args[index + 1] for index, value in enumerate(args[:-1]) if value == flag]


def labels_from_flags():
    return dict(value.split('=', 1) if '=' in value else (value, '') for value in option_values('--label'))


def labels_for(resource):
    return resource.get('Labels', resource.get('Config', {}).get('Labels', {}))


def selected(resources):
    filters = option_values('--filter') + option_values('-f')
    output = []
    for identifier, resource in resources.items():
        matches = True
        for condition in filters:
            field, _, value = condition.partition('=')
            if field == 'label':
                key, separator, expected = value.partition('=')
                if key not in labels_for(resource) or (separator and labels_for(resource)[key] != expected):
                    matches = False
            elif field == 'name' and value not in resource.get('Name', identifier):
                matches = False
        if matches:
            output.append(resource)
    return output


def formatted(resource):
    formats = option_values('--format')
    if not formats:
        return json.dumps([resource])
    template = formats[-1]
    if 'range .Mounts' in template:
        return ''.join(mount['Name'] + '\n' for mount in resource.get('Mounts', []) if mount.get('Type') == 'volume')
    if 'range .NetworkSettings.Networks' in template:
        return ''.join(network['NetworkID'] + '\n' for network in resource.get('NetworkSettings', {}).get('Networks', {}).values())

    def substitute(match):
        expression = match.group(1).strip()
        indexed = re.fullmatch(r'index\s+\.(?:Config\.)?Labels\s+[\'"]([^\'"]+)[\'"]', expression)
        if indexed:
            return labels_for(resource).get(indexed[1], '')
        if expression in ['json .Labels', 'json .Config.Labels']:
            return json.dumps(labels_for(resource))
        if expression in ['json .', '.']:
            return json.dumps(resource)
        value = resource
        for part in expression.lstrip('.').split('.'):
            value = value.get(part, '') if isinstance(value, dict) else ''
        if isinstance(value, bool):
            return str(value).lower()
        return str(value)

    return re.sub(r'{{\s*(.*?)\s*}}', substitute, template)


def inspect(resources):
    targets = [value for value in args[1:] if value in resources]
    if not targets:
        print('Error response from daemon: No such fixture resource', file=sys.stderr)
        raise SystemExit(1)
    for target in targets:
        print(formatted(resources[target]))


def expand(value):
    value = value.strip().strip('"\'')

    def substitute(match):
        expression = match[1]
        key = re.split(r'[:?+-]', expression, 1)[0]
        if key in os.environ:
            return os.environ[key]
        if ':-' in expression:
            return expression.split(':-', 1)[1]
        return ''

    return re.sub(r'\${([^}]+)}', substitute, value)


def compose_labels():
    # Read label blocks for fake resources; full Compose validation is separate.
    data = (root / 'compose.yaml').read_text()
    sections = {'services': {}, 'volumes': {}, 'networks': {}}
    anchors = {}
    section = resource = anchor = None
    label_indent = None
    for line in data.splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        indent = len(line) - len(line.lstrip())
        field, separator, value = line.strip().partition(':')
        if not separator:
            continue
        value = value.strip()
        if indent == 0:
            section = field if field in sections else None
            resource = None
            anchor = value[1:] if value.startswith('&') else None
            if anchor:
                anchors[anchor] = {}
            label_indent = None
        elif anchor and indent == 2:
            anchors[anchor][field] = expand(value)
        elif section and indent == 2:
            resource = field
            sections[section].setdefault(resource, {})
            label_indent = None
        elif section and resource:
            if field == 'labels' and indent == 4:
                label_indent = 6
                if value.startswith('*'):
                    sections[section][resource].update(anchors[value[1:]])
            elif label_indent is not None and indent == label_indent:
                sections[section][resource][field] = expand(value)
            elif label_indent is not None and indent < label_indent:
                label_indent = None
    return sections


def install_resources():
    metadata = compose_labels()
    common = {'com.docker.compose.project': 'cloudflare-panel-hardened'}
    for service in ['panel', 'proxy']:
        identifier = 'fixture-' + service
        volume_names = ['panel-data', 'panel-key'] if service == 'panel' else ['proxy-data', 'proxy-config']
        state['containers'][identifier] = {
            'Id': identifier, 'ID': identifier,
            'Name': 'cloudflare-panel-hardened-' + service + '-1',
            'Config': {'Labels': dict(common, **{
                'com.docker.compose.service': service,
                'com.docker.compose.project.working_dir': str(root),
            }, **metadata['services'].get(service, {}))},
            'State': {'Status': 'running', 'Running': True},
            'Mounts': [{'Type': 'volume', 'Name': 'cloudflare-panel-hardened_' + name} for name in volume_names],
            'NetworkSettings': {'Networks': {'cloudflare-panel-hardened_default': {'NetworkID': 'fixture-network'}}},
        }
    for name, custom_labels in metadata['volumes'].items():
        identifier = 'cloudflare-panel-hardened_' + name
        state['volumes'].setdefault(identifier, {
            'Name': identifier, 'Labels': dict(common, **{'com.docker.compose.volume': name}, **custom_labels),
        })
    identifier = 'cloudflare-panel-hardened_default'
    state['networks'].setdefault(identifier, {
        'Name': identifier, 'Id': 'fixture-network',
        'Labels': dict(common, **{'com.docker.compose.network': 'default'}, **metadata['networks'].get('default', {})),
    })
    configuration = hashlib.sha256()
    for path in sorted((root / 'deploy').glob('Caddyfile.*')):
        configuration.update(path.read_bytes())
    if 'proxy_config' not in state or '--force-recreate' in args:
        state['proxy_config'] = configuration.hexdigest()
    state['events'].append({'operation': 'up', 'root': str(root), 'args': args})
    save()


for kind, collection, identifier in [
    ('CONTAINER', 'containers', 'existing-container'),
    ('VOLUME', 'volumes', 'cloudflare-panel-hardened_panel-data'),
    ('NETWORK', 'networks', 'cloudflare-panel-hardened_default'),
]:
    if os.environ.get('FIXTURE_EXISTING_' + kind) == 'true':
        resource = {'Name': identifier, 'Id': identifier,
                    'Labels': {'com.docker.compose.project': 'cloudflare-panel-hardened'}}
        if collection == 'containers':
            resource = {'Name': identifier, 'Id': identifier, 'ID': identifier,
                        'Config': {'Labels': dict(resource['Labels'], **{
                            'com.docker.compose.service': 'panel',
                            'com.docker.compose.project.working_dir': '/different/installation',
                        })}, 'State': {'Status': 'running', 'Running': True}}
        state[collection].setdefault(identifier, resource)
save()

if args == ['version', '--format', '{{.Server.Version}}']:
    if os.environ.get('FIXTURE_ENGINE_VERSION_FAIL') == 'true':
        raise SystemExit(1)
    print(os.environ.get('FIXTURE_ENGINE_VERSION', '28.0.0'))
elif args == ['compose', 'version', '--short']:
    if os.environ.get('FIXTURE_COMPOSE_MISSING') == 'true':
        raise SystemExit(1)
    print(os.environ.get('FIXTURE_COMPOSE_VERSION', '2.24.4'))
elif args == ['info']:
    if os.environ.get('FIXTURE_DAEMON_FAIL') == 'true':
        raise SystemExit(1)
elif args[:1] == ['ps'] or args[:2] == ['container', 'ls']:
    for resource in selected(state['containers']):
        print(formatted(resource) if '--format' in args else resource['Id'])
elif args[:2] == ['volume', 'ls']:
    for resource in selected(state['volumes']):
        print(formatted(resource) if '--format' in args else resource['Name'])
elif args[:2] == ['network', 'ls']:
    for resource in selected(state['networks']):
        print(formatted(resource) if '--format' in args else resource.get('Id', resource['Name']))
elif args[:2] == ['volume', 'create']:
    identifier = args[-1]
    state['volumes'].setdefault(identifier, {'Name': identifier, 'Labels': labels_from_flags()})
    state['events'].append({'operation': 'claim', 'name': identifier, 'root': str(root)})
    save()
    print(identifier)
elif args[:2] == ['volume', 'inspect']:
    inspect(state['volumes'])
elif args[:2] == ['network', 'inspect']:
    by_name_and_id = dict(state['networks'])
    by_name_and_id.update({resource.get('Id', key): resource for key, resource in state['networks'].items()})
    inspect(by_name_and_id)
elif args[:2] == ['container', 'inspect'] or args[:1] == ['inspect']:
    inspect(state['containers'])
elif args[:1] == ['logs'] or args[:2] == ['container', 'logs']:
    assert args[-1] in state['containers'], args
    print('fixture application log')
elif args[:1] == ['stop'] or args[:2] == ['container', 'stop']:
    identifiers = [value for value in args[1:] if value in state['containers']]
    assert identifiers, args
    for identifier in identifiers:
        state['containers'][identifier]['State'] = {'Status': 'exited', 'Running': False}
    state['events'].append({'operation': 'stop', 'root': str(root), 'containers': identifiers})
    save()
elif args[:1] == ['build']:
    sys.stdin.buffer.read()
    if os.environ.get('FIXTURE_BUILD_FAIL') == 'true':
        raise SystemExit(1)
    image = 'sha256:' + '0123456789abcdef' * 4
    Path(args[args.index('--iidfile') + 1]).write_text(image + '\n')
    state['images'][image] = {'Config': {'Labels': {'org.opencontainers.image.revision': os.environ['FIXTURE_REVISION']}}}
    save()
elif args[:2] == ['image', 'inspect']:
    if os.environ.get('FIXTURE_MISSING_IMAGE') == 'true' and args[-1] not in state['images']:
        print('Error response from daemon: No such image', file=sys.stderr)
        raise SystemExit(1)
    print(os.environ.get('FIXTURE_IMAGE_REVISION', os.environ['FIXTURE_REVISION']))
elif args[:1] == ['compose']:
    operations = ['config', 'up', 'cp', 'exec', 'ps', 'logs', 'stop', 'restart', 'run']
    operation = next((value for value in args[1:] if value in operations), None)
    if operation is None:
        raise SystemExit('unexpected fixture Compose invocation: ' + repr(args))
    if operation == 'config' and os.environ.get('FIXTURE_CONFIG_FAIL') == 'true':
        raise SystemExit(1)
    if operation == 'up':
        install_resources()
        if os.environ.get('FIXTURE_START_FAIL') == 'true':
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
