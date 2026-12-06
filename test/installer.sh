#!/usr/bin/env bash
set -euo pipefail
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
python3 - "$project_dir" <<'PY'
import json
import os
from pathlib import Path
import pty
import shutil
import subprocess
import sys
import tempfile

project = Path(sys.argv[1])
image = 'sha256:' + '0123456789abcdef' * 4
passed = 0
base_env = dict(os.environ, GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL='/dev/null',
                GIT_TERMINAL_PROMPT='0')
for key in list(base_env):
    if key.startswith(('PANEL_', 'COMPOSE_', 'FIXTURE_', 'INSTALL_FIXTURE_')):
        del base_env[key]

with tempfile.TemporaryDirectory(prefix='panel-installer-fixture-') as temporary:
    root = Path(temporary)
    template = root / 'template'
    template.mkdir()
    for name in ['scripts', 'deploy']:
        shutil.copytree(project / name, template / name)
    for name in ['Dockerfile', '.dockerignore', 'compose.yaml', 'compose.https.yaml']:
        shutil.copy2(project / name, template / name)
    (template / 'src').mkdir()
    (template / 'public').mkdir()
    (template / 'src/server.js').write_text('// disposable installation fixture\n')
    (template / 'public/index.html').write_text('<p>Fixture</p>\n')
    (template / 'package.json').write_text('{}\n')
    (template / '.gitignore').write_text('.env*\n.install.lock/\nartifacts/\n')
    for command in [
        ['git', 'init', '-q', '--template='],
        ['git', 'config', 'user.name', 'Installer fixture'],
        ['git', 'config', 'user.email', 'fixture@example.invalid'],
        ['git', 'add', '.'],
        ['git', 'commit', '-qm', 'Disposable installer source'],
    ]:
        subprocess.run(command, cwd=template, env=base_env, check=True,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=template,
                                       env=base_env, text=True).strip()
    commands = root / 'bin'
    commands.mkdir()
    helper = project / 'test/helpers/installer-command.py'
    for tool in ['docker', 'curl', 'sleep']:
        shutil.copy2(helper, commands / tool)
        (commands / tool).chmod(0o700)

    def fixture(name):
        directory = root / name
        shutil.copytree(template, directory)
        log = root / (name + '.jsonl')
        env = dict(base_env, PATH=str(commands) + os.pathsep + base_env['PATH'],
                   INSTALL_FIXTURE_ROOT=str(directory), INSTALL_FIXTURE_LOG=str(log),
                   FIXTURE_REVISION=revision)
        return directory, log, env

    def records(log):
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def mutation(record):
        if record['tool'] != 'docker':
            return False
        args = record['args']
        return args[:1] == ['build'] or (args[:1] == ['compose'] and any(
            value in args for value in ['up', 'cp', 'exec', 'stop', 'restart', 'run']))

    def run(target, args=None, *, overrides=None, expected=0, tty_input=None, script='install.sh'):
        directory, log, env = target
        args = args or []
        env = dict(env, **(overrides or {}))
        command = ['/usr/bin/env', 'bash', str(directory / 'scripts' / script), *args]
        if tty_input is not None:
            master, slave = pty.openpty()
            process = subprocess.Popen(command, cwd=directory, env=env, stdin=slave,
                                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            os.close(slave)
            os.write(master, tty_input.encode())
            try:
                output, _ = process.communicate(timeout=30)
            finally:
                os.close(master)
            status = process.returncode
        else:
            result = subprocess.run(command, cwd=directory, env=env, input='',
                                    capture_output=True, text=True, timeout=30)
            output, status = result.stdout + result.stderr, result.returncode
        assert (status == 0) if expected == 0 else (status != 0), (args, status, output)
        if expected:
            assert '服务已就绪' not in output, output
        return output

    def clean_failure(name, args=None, overrides=None):
        target = fixture(name)
        output = run(target, args, overrides=overrides, expected=1)
        directory, log, _ = target
        assert not (directory / '.env.install').exists(), output
        assert not (directory / '.env.image').exists(), output
        assert not (directory / '.install.lock').exists(), output
        assert not any(map(mutation, records(log))), records(log)
        return target, output

    def ok(name):
        global passed
        passed += 1
        print(f'ok {passed} - {name}', flush=True)

    def saved_config(directory, mode='local', port='8443', domain='', allowed=''):
        values = {'PANEL_INSTALL_MODE': mode, 'PANEL_HTTPS_PORT': port,
                  'PANEL_DOMAIN': domain, 'PANEL_ALLOWED_CIDRS': allowed,
                  'PANEL_INSTALL_REVISION': revision}
        (directory / '.env.install').write_text(''.join(f'{key}={value}\n' for key, value in values.items()))
        (directory / '.env.image').write_text(f'PANEL_IMAGE={image}\n')

    print('TAP version 13', flush=True)
    target = fixture('help')
    assert '安装向导' in run(target, ['--help'])
    assert not records(target[1])
    ok('help has no Docker side effects')

    for name, version in [('old-v1', '1.29.2'), ('below-floor', '2.24.3'), ('bad-version', 'unknown')]:
        clean_failure(name, ['--local'], {'FIXTURE_COMPOSE_VERSION': version})
        ok(f'prerequisite rejects Compose {version}')
    clean_failure('missing-plugin', ['--local'], {'FIXTURE_COMPOSE_MISSING': 'true'})
    ok('missing Compose plugin stops before writes')
    clean_failure('daemon', ['--local'], {'FIXTURE_DAEMON_FAIL': 'true'})
    ok('unavailable Docker daemon stops before writes')

    for tool in ['docker', 'git', 'curl']:
        target = fixture('missing-' + tool)
        restricted = root / ('path-without-' + tool)
        restricted.mkdir()
        for name in ['git', 'docker', 'curl', 'dirname', 'python3', 'bash']:
            if name == tool:
                continue
            source = (commands / name) if (commands / name).exists() else Path(shutil.which(name))
            (restricted / name).symlink_to(source)
        output = run(target, ['--local'], overrides={'PATH': str(restricted)}, expected=1)
        assert tool in output or 'Docker' in output, output
        assert not (target[0] / '.env.install').exists()
        assert not any(map(mutation, records(target[1])))
        ok(f'missing {tool} receives a prerequisite error')

    clean_failure('non-tty')
    ok('non-interactive use requires an explicit mode')
    for index, args in enumerate([['--local', '--public'], ['--unknown'], ['--port'], ['--local', '--domain', 'panel.example.com']]):
        clean_failure('bad-options-' + str(index), args)
        ok('reject invalid command options ' + str(index + 1))

    for index, domain in enumerate([
        'https://panel.example.com', 'panel.example.com/path', '*.example.com',
        'panel..example.com', '-bad.example.com', 'panel.example.com.',
        'panel.123', 'panel.${HOME}', 'panel.example.com\nPANEL_HTTPS_PORT=9443',
    ]):
        clean_failure('bad-domain-' + str(index), ['--public', '--domain', domain, '--allow', '203.0.113.7'])
        ok('reject unsafe or invalid domain ' + str(index + 1))

    for index, allowed in enumerate([
        '', '0.0.0.0/0', '::/0', '256.1.1.1', '1.2.3.4/33', '2001:db8::/129',
        '::1::2', '192.168.01.1', '${HOME}', '1.2.3.4\nPANEL_DOMAIN=evil.example',
        '1.2.3.4/24/3', '2001:db8:00000::1',
    ]):
        clean_failure('bad-allow-' + str(index), ['--public', '--domain', 'panel.example.com', '--allow', allowed])
        ok('reject unsafe or invalid allowlist ' + str(index + 1))
    for index, port in enumerate(['80', '0', '65536', '08443', '8443\nPANEL_DOMAIN=evil.example']):
        clean_failure('bad-port-' + str(index), ['--local', '--port', port])
        ok('reject invalid local port ' + str(index + 1))

    target = fixture('manual-image')
    (target[0] / '.env.image').write_text('previous manual image\n')
    run(target, ['--local'], expected=1)
    assert (target[0] / '.env.image').read_text() == 'previous manual image\n'
    assert not (target[0] / '.env.install').exists()
    assert not any(map(mutation, records(target[1])))
    ok('existing manual deployment is preserved')
    for kind in ['CONTAINER', 'VOLUME', 'NETWORK']:
        clean_failure('existing-' + kind.lower(), ['--local'], {'FIXTURE_EXISTING_' + kind: 'true'})
        ok('existing project ' + kind.lower() + ' blocks a new installation')
    target = fixture('lock')
    (target[0] / '.install.lock').mkdir()
    run(target, ['--local'], expected=1)
    assert (target[0] / '.install.lock').exists()
    assert not (target[0] / '.env.install').exists()
    ok('concurrent-install lock is retained')

    for name in ['compose.yaml', 'deploy/Caddyfile.local', 'scripts/panel.sh', 'src/server.js']:
        target = fixture('dirty-' + name.replace('/', '-'))
        with (target[0] / name).open('a') as output:
            output.write('\n# unreviewed change\n')
        run(target, ['--local'], expected=1)
        assert not (target[0] / '.env.install').exists()
        assert not any(map(mutation, records(target[1])))
        ok('uncommitted installation input is rejected: ' + name)

    target = fixture('local-success')
    output = run(target, ['--local', '--port', '9443'])
    directory, log, _ = target
    assert 'https://localhost:9443' in output and 'fixture-once-only-token' in output
    assert 'ssh -N -L 9443:127.0.0.1:9443' in output
    assert (directory / 'artifacts/panel-local-ca.crt').read_text() == 'fixture public CA\n'
    assert (directory / '.env.install').stat().st_mode & 0o777 == 0o600
    assert not (directory / '.install.lock').exists()
    assert sum(row['args'][:1] == ['build'] for row in records(log)) == 1
    assert any('--cacert' in row['args'] and row['tool'] == 'curl' for row in records(log))
    ok('local install builds once, exports the CA and prints exact connection guidance')
    log.unlink()
    run(target)
    assert not any(row['args'][:1] == ['build'] for row in records(log))
    ok('same-source rerun reuses the saved configuration and image')
    log.unlink()
    before = (directory / '.env.install').read_bytes()
    run(target, ['--public', '--domain', 'other.example.com', '--allow', '203.0.113.7'], expected=1)
    assert (directory / '.env.install').read_bytes() == before
    assert not any(map(mutation, records(log)))
    ok('rerun with new mode options preserves saved configuration')

    target = fixture('public-success')
    output = run(target, ['--public', '--domain', 'panel.example.com', '--allow', '203.0.113.7/32 2001:db8::1/128'])
    assert 'https://panel.example.com' in output
    assert not (target[0] / 'artifacts/panel-local-ca.crt').exists()
    row = next(row for row in records(target[1]) if row['tool'] == 'docker' and 'up' in row['args'])
    assert str(target[0] / 'compose.https.yaml') in row['args']
    assert row['env']['PANEL_ALLOWED_CIDRS'] == '203.0.113.7/32 2001:db8::1/128'
    ok('public install persists both address families and uses the HTTPS override')

    target = fixture('interactive-local')
    assert 'https://localhost:8443' in run(target, tty_input='2\n')
    ok('interactive local choice runs the complete wizard')
    target = fixture('interactive-public')
    assert 'https://panel.example.com' in run(target, tty_input='1\npanel.example.com\n203.0.113.7\n')
    ok('interactive public choice saves entered domain and allowlist')

    for name, variable in [('build', 'FIXTURE_BUILD_FAIL'), ('config', 'FIXTURE_CONFIG_FAIL'),
                           ('start', 'FIXTURE_START_FAIL'), ('TLS', 'FIXTURE_CURL_FAIL'),
                           ('CA', 'FIXTURE_CA_FAIL'), ('CA-readiness', 'FIXTURE_CA_READINESS_FAIL'),
                           ('token', 'FIXTURE_TOKEN_FAIL')]:
        target = fixture('fail-' + name.lower())
        run(target, ['--local'], overrides={variable: 'true'}, expected=1)
        assert (target[0] / '.env.install').exists()
        assert not (target[0] / '.install.lock').exists()
        if name == 'build':
            assert not (target[0] / '.env.image').exists()
        output = run(target)
        assert '服务已就绪' in output
        ok(name + ' failure retains recoverable state and rerun succeeds')

    target = fixture('bad-label')
    run(target, ['--local'], overrides={'FIXTURE_IMAGE_REVISION': 'f' * 40}, expected=1)
    assert not any('up' in row['args'] for row in records(target[1]))
    ok('image revision mismatch prevents service startup')

    target = fixture('public-TLS-failure')
    run(target, ['--public', '--domain', 'panel.example.com', '--allow', '203.0.113.7'],
        overrides={'FIXTURE_CURL_FAIL': 'true'}, expected=1)
    ok('public certificate verification failure prevents success output')

    for status in ['403', '500', '502', '404']:
        target = fixture('public-http-' + status)
        output = run(target, ['--public', '--domain', 'panel.example.com', '--allow', '203.0.113.7'],
                     overrides={'FIXTURE_HTTP_STATUS': status}, expected=0 if status == '403' else 1)
        if status == '403':
            assert '服务已就绪' in output
        ok('public HTTPS response ' + status + (' accepts the allowlist denial' if status == '403' else ' prevents success output'))

    target = fixture('local-http-403')
    run(target, ['--local'], overrides={'FIXTURE_HTTP_STATUS': '403'}, expected=1)
    ok('local HTTPS response must indicate a working session endpoint')

    for name, mode, domain, allowed in [('local', 'local', '', ''), ('public', 'public', 'panel.example.com', '203.0.113.7')]:
        for action in ['start', 'stop', 'restart', 'status', 'logs', 'token']:
            target = fixture('manage-' + name + '-' + action)
            saved_config(target[0], mode=mode, port='9443', domain=domain, allowed=allowed)
            run(target, [action], script='panel.sh', overrides={
                'PANEL_IMAGE': 'attacker.example/image:latest', 'PANEL_DOMAIN': 'evil.example.com',
                'PANEL_HTTPS_PORT': '10443', 'PANEL_ALLOWED_CIDRS': '0.0.0.0/0',
                'COMPOSE_FILE': 'evil.yaml', 'COMPOSE_PROJECT_NAME': 'evil', 'COMPOSE_PROFILES': 'evil',
                'COMPOSE_ENV_FILES': 'evil.env',
            })
            commands_seen = [row for row in records(target[1]) if row['args'][:1] == ['compose'] and '--project-directory' in row['args']]
            assert commands_seen, records(target[1])
            for row in commands_seen:
                assert row['env']['PANEL_IMAGE'] == image
                assert row['env']['PANEL_HTTPS_PORT'] == '9443'
                assert row['env']['PANEL_DOMAIN'] == domain
                assert row['env']['PANEL_ALLOWED_CIDRS'] == allowed
                assert row['env']['COMPOSE_FILE'] is None
                assert row['env']['COMPOSE_PROJECT_NAME'] is None
                assert row['env']['COMPOSE_PROFILES'] is None
                assert row['env']['COMPOSE_ENV_FILES'] is None
                assert (str(target[0] / 'compose.https.yaml') in row['args']) == (mode == 'public')
            ok(f'{name} management {action} uses persisted values and fixed Compose arguments')

    for index, change in enumerate([
        lambda s: s + 'PANEL_DOMAIN=evil.example.com\n',
        lambda s: s + 'UNKNOWN=$(touch fixture-injected)\n',
        lambda s: s.replace('PANEL_HTTPS_PORT=8443', 'PANEL_HTTPS_PORT=0'),
        lambda s: s.replace('PANEL_INSTALL_MODE=local', 'PANEL_INSTALL_MODE=other'),
        lambda s: s.replace('PANEL_DOMAIN=', 'PANEL_DOMAIN=evil.example.com'),
    ]):
        target = fixture('bad-config-' + str(index))
        saved_config(target[0])
        path = target[0] / '.env.install'
        path.write_text(change(path.read_text()))
        run(target, ['start'], expected=1, script='panel.sh')
        assert not any(map(mutation, records(target[1])))
        assert not (target[0] / 'fixture-injected').exists()
        ok('invalid saved configuration is rejected before startup ' + str(index + 1))

    for name in ['.env.image', '.env.install']:
        target = fixture('symlink-' + name.replace('.', ''))
        saved_config(target[0])
        destination = root / (name.replace('.', '') + '-outside')
        (target[0] / name).rename(destination)
        (target[0] / name).symlink_to(destination)
        run(target, ['start'], expected=1, script='panel.sh')
        assert not any(map(mutation, records(target[1])))
        ok('saved configuration symlink is rejected: ' + name)

    for name in ['artifacts', 'artifacts/panel-local-ca.crt']:
        target = fixture('artifact-link-' + name.replace('/', '-'))
        destination = root / (name.replace('/', '-') + '-outside')
        if name == 'artifacts':
            destination.mkdir()
        else:
            destination.write_text('preserved external file\n')
            (target[0] / 'artifacts').mkdir()
        (target[0] / name).symlink_to(destination)
        run(target, ['--local'], expected=1)
        if destination.is_file():
            assert destination.read_text() == 'preserved external file\n'
        else:
            assert not list(destination.iterdir())
        ok('CA export rejects an artifact symlink: ' + name)

    target = fixture('image-config-injection')
    saved_config(target[0])
    (target[0] / '.env.image').write_text('PANEL_IMAGE=$(touch fixture-injected)\n')
    run(target, ['start'], expected=1, script='panel.sh')
    assert not (target[0] / 'fixture-injected').exists()
    assert not any(map(mutation, records(target[1])))
    ok('image configuration is parsed without shell evaluation')

    print(f'1..{passed}\n# {passed} installer regression scenarios passed', flush=True)
PY
