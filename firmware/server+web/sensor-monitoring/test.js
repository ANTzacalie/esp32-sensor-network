// Node 20+. Run "node test.js --help" for build and connection options.
'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { mkdtemp, readdir, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { parseArgs } = require('node:util');

const demoAccount = { email: 'admin@sensornet.local', password: 'SensorNet2026!' };
const sample = { temperature: 22.75, pressure: 1012.8, humidity: 48.5, movement: 2, light: 7301 };
let passed = 0;

async function check(name, run) {
    try {
        await run();
    } catch (error) {
        throw new Error(`${name}\n  ${error.message}`, { cause: error });
    }
    passed++;
    console.log(`PASS  ${name}`);
}

function sessionClient(baseUrl) {
    const cookies = new Map();
    async function request(method, route, status, body, headers = {}) {
        headers = { ...headers };
        if (cookies.size) headers.Cookie = [...cookies.values()].join('; ');
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(baseUrl + route, {
            method, headers, body: JSON.stringify(body), redirect: 'error',
            signal: AbortSignal.timeout(10000),
        });
        for (const header of response.headers.getSetCookie()) {
            const cookie = header.split(';')[0];
            cookies.set(cookie.split('=')[0], cookie);
        }
        assert.equal(response.status, status, `${method} ${route} returned HTTP ${response.status}, expected ${status}`);
        return response;
    }
    return {
        request,
        get: async route => (await request('GET', route, 200)).json(),
        post: async (route, body, headers) => (await request('POST', route, 200, body, headers)).json(),
    };
}

async function exerciseApi(baseUrl, account, sensorKey) {
    const { request, get, post } = sessionClient(baseUrl);
    await check('GET dashboard HTML, scripts, stylesheet and bundled fonts', async () => {
        const html = await (await request('GET', '/', 200)).text();
        const scripts = Array.from(html.matchAll(/<script\b[^>]*\bsrc=["'](\/(?!\/)[^"']+)["']/gi), match => match[1]);
        assert.ok(scripts.includes('/app.js'), 'Dashboard must load the application script');
        assert.ok(html.includes('/styles.css'), 'Dashboard must load the stylesheet');
        for (const asset of ['/styles.css', ...scripts]) {
            const type = asset.endsWith('.css') ? /text\/css/ : /javascript/;
            const response = await request('GET', asset, 200);
            assert.match(response.headers.get('content-type') || '', type);
            const content = await response.text();
            assert.ok(content.length > 0);
            if (asset === '/styles.css') {
                const fonts = [...content.matchAll(/url\(["']?(\/fonts\/[^"')]+\.woff2)["']?\)/g)];
                assert.ok(fonts.length > 0, 'Expected locally bundled fonts');
                for (const [, font] of fonts) {
                    const bytes = Buffer.from(await (await request('GET', font, 200)).arrayBuffer());
                    assert.equal(bytes.toString('ascii', 0, 4), 'wOF2', font);
                }
            }
        }
    });
    await check('GET anonymous session and protected routes', async () => {
        assert.equal((await get('/api/session')).authenticated, false);
        for (const route of ['/api/banks', '/api/banks/1/modules', '/api/modules/1/history']) {
            await request('GET', route, 401);
        }
    });
    await check('HEAD and OPTIONS on the session resource', async () => {
        assert.equal(await (await request('HEAD', '/api/session', 200)).text(), '');
        const options = await request('OPTIONS', '/api/session', 200);
        assert.match(options.headers.get('allow') || '', /\bGET\b/);
    });
    await check('DELETE, PUT and PATCH return 405 on the session resource', async () => {
        for (const method of ['DELETE', 'PUT', 'PATCH']) {
            await request(method, '/api/session', 405);
        }
    });
    await check('POST rejects an unknown account and uploads without a sensor key', async () => {
        await request('POST', '/api/login', 401, { email: randomUUID() + '@example.invalid', password: randomUUID() });
        await request('POST', '/api/ingest/-1/-1', 401, { ...sample, humidity: 101 });
        await request('POST', '/api/ingest/matrix', 401, []);
    });
    await check('POST login and GET authenticated session with the returned cookie', async () => {
        const email = account.email.trim().toLowerCase();
        assert.equal((await post('/api/login', account)).email, email);
        const session = await get('/api/session');
        assert.equal(session.authenticated, true);
        assert.equal(session.email, email);
    });
    try {
        let sensor;
        await check('GET banks, module details and chronological history', async () => {
            const banks = await get('/api/banks');
            const bank = banks.find(candidate => candidate.modules > 0);
            assert.ok(bank, 'Expected a bank with at least one configured module');
            const modules = await get(`/api/banks/${bank.id}/modules`);
            assert.equal(modules.length, bank.modules);
            assert.ok(modules.every(module => module.bankId === bank.id));
            sensor = modules[0];
            assert.ok(Number.isInteger(sensor.id) && Number.isInteger(sensor.number));
            const points = await get(`/api/modules/${sensor.id}/history`);
            assert.ok(Array.isArray(points));
            assert.ok(points.every((p, i) => Number.isFinite(p.temperature) && typeof p.recordedAt === 'string'
                && (i === 0 || p.recordedAt >= points[i - 1].recordedAt)));
        });
        if (sensorKey) await exerciseIngestion({ request, get, post }, sensor, sensorKey);
    } finally {
        await check('POST logout invalidates access to the dashboard API', async () => {
            assert.equal((await post('/api/logout')).status, 'ok');
            assert.equal((await get('/api/session')).authenticated, false);
            await request('GET', '/api/banks', 401);
        });
    }
}

async function exerciseIngestion({ request, get, post }, sensor, sensorKey) {
    const keyHeader = { 'X-Sensor-Key': sensorKey };
    const single = `/api/ingest/${sensor.bankId}/${sensor.number}`;
    const matrix = '/api/ingest/matrix';
    const history = hours => get(`/api/modules/${sensor.id}/history?hours=${hours}`);
    const headers = ['bank', 'sensor number', 'timestamp', 'temperature', 'pressure', 'humidity', 'motion', 'lux', 'lat', 'lon'];
    let serverTime;
    await check('POST one reading, then GET its measurements and GPS coordinates', async () => {
        const reading = { ...sample, latitude: 44.4268, longitude: 26.1025 };
        const result = await post(single, reading, keyHeader);
        assert.equal(result.status, 'accepted');
        assert.equal(result.bankId, sensor.bankId);
        assert.equal(result.moduleNumber, sensor.number);
        const modules = await get(`/api/banks/${sensor.bankId}/modules`);
        const updated = modules.find(module => module.id === sensor.id);
        assert.equal(updated.recordedAt, result.recordedAt);
        assert.equal(updated.status, 'online');
        for (const field of Object.keys(reading)) assert.equal(updated[field], reading[field], field);
        // Use the server's own wall clock for matrix rows regardless of the test runner's time zone.
        serverTime = Date.parse(result.recordedAt.slice(0, 23) + 'Z');
        assert.ok(Number.isFinite(serverTime), 'Expected an ISO local timestamp');
        assert.ok((await history(1)).some(point => point.recordedAt === result.recordedAt && point.light === sample.light));
    });
    const row = (hoursAgo, light) => [
        sensor.bankId, sensor.number, new Date(serverTime - hoursAgo * 3600000).toISOString().slice(0, -1),
        23, 1000, 40, 'on', light, null, null,
    ];
    await check('Outdoor uploads preserve absent measurements as null and real zeros as zero', async () => {
        const outdoor = { temperature: 19.25, pressure: 1007, light: 7325 };
        await post(single, outdoor, keyHeader);
        const latest = (await get(`/api/banks/${sensor.bankId}/modules`)).find(module => module.id === sensor.id);
        assert.equal(latest.humidity, null);
        assert.equal(latest.movement, null);
        assert.equal(latest.light, outdoor.light);
        const timestamp = new Date(serverTime - 300000).toISOString().slice(0, -1);
        const outdoorHeaders = ['bank', 'sensor number', 'timestamp', 'temperature', 'pressure', 'light'];
        const outdoorRow = [sensor.bankId, sensor.number, timestamp, 19.25, 1007, 7326];
        assert.equal((await post(matrix, { headers: outdoorHeaders, rows: [outdoorRow] }, keyHeader)).rowsAccepted, 1);
        await post(single, { ...outdoor, humidity: 0, movement: 0, light: 7327 }, keyHeader);
        const points = await history(1);
        for (const [light, expected] of [[7325, null], [7326, null], [7327, 0]]) {
            const point = points.find(candidate => candidate.light === light);
            assert.equal(point.humidity, expected);
            assert.equal(point.movement, expected);
        }
    });
    await check('POST a sensor matrix and GET readings in the requested hour windows', async () => {
        const rows = [row(0.25, 7311), row(2, 7312), row(25, 7313), row(32 * 24, 7314)];
        assert.deepEqual(await post(matrix, { headers, rows }, keyHeader), { status: 'accepted', rowsAccepted: 4 });
        for (const [hours, expected] of [[1, [7311]], [24, [7312, 7311]], [720, [7313, 7312, 7311]]]) {
            const points = (await history(hours)).filter(point => point.light >= 7311 && point.light <= 7314);
            assert.deepEqual(points.map(point => point.light), expected, `Wrong readings in ${hours}h history`);
            assert.ok(points.every(point => point.movement === 1), 'Matrix motion "on" should persist as 1');
        }
    });
    await check('Matrix timestamps with offsets and Unix milliseconds identify the same instant', async () => {
        const time = Date.now() - 3 * 60000;
        const utc = new Date(time).toISOString();
        const offset = new Date(time + 5.5 * 3600000).toISOString().replace('Z', '+05:30');
        const rows = [utc, offset, time].map((timestamp, index) => {
            const reading = row(0, 7340 + index);
            reading[2] = timestamp;
            return reading;
        });
        assert.equal((await post(matrix, [headers, ...rows], keyHeader)).rowsAccepted, rows.length);
        const points = (await history(1)).filter(point => point.light >= 7340 && point.light <= 7342);
        assert.deepEqual(points.map(point => point.light), [7340, 7341, 7342]);
        assert.equal(new Set(points.map(point => point.recordedAt)).size, 1);
    });
    await check('POST rejects invalid readings, missing modules and unpaired GPS', async () => {
        await request('POST', single, 400, { ...sample, humidity: 101 }, keyHeader);
        await request('POST', single, 400, { ...sample, latitude: 44 }, keyHeader);
        await request('POST', '/api/ingest/-1/-1', 404, sample, keyHeader);
        await request('POST', matrix, 400, [headers, row(0.1, 'NaN')], keyHeader);
        const coordinates = row(0.1, 7315);
        coordinates.splice(-2, 2, 'invalid', 'invalid');
        await request('POST', matrix, 400, [headers, coordinates], keyHeader);
    });
    await check('A rejected matrix leaves no partial readings in history', async () => {
        const before = await history(1);
        const bad = row(0.1, -1);
        await request('POST', matrix, 400, { matrix: [headers, row(0.15, 7320), bad] }, keyHeader);
        assert.deepEqual(await history(1), before);
    });
    await check('Authenticated DELETE rejects removal and preserves stored readings', async () => {
        const before = await history(24);
        assert.ok(before.some(point => point.light === sample.light));
        await request('DELETE', `/api/modules/${sensor.id}/history`, 405);
        assert.deepEqual(await history(24), before);
    });
}

async function bootJar() {
    const dir = path.join(__dirname, 'build', 'libs');
    const files = await readdir(dir).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    const jars = files.filter(file => file.endsWith('.jar') && !file.endsWith('-plain.jar'));
    if (jars.length !== 1) throw new Error('Build the application with gradlew.bat bootJar (./gradlew bootJar on Unix), or select a built JAR with --jar <path>.');
    return path.join(dir, jars[0]);
}

async function runIsolated(jar) {
    const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
    const directory = await mkdtemp(path.join(tmpdir(), 'sensormon-test-'));
    const key = randomUUID();
    const child = spawn(java, ['-jar', jar, '--server.address=127.0.0.1', '--server.port=0',
        '--spring.datasource.url=jdbc:sqlite:./data/test.db'], {
        cwd: directory, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, SENSOR_API_KEY: key },
    });
    const closed = new Promise(resolve => child.once('close', resolve));
    const log = [];
    let baseUrl;
    let launchError;
    child.on('error', error => { launchError = error; });
    for (const stream of [child.stdout, child.stderr]) {
        createInterface({ input: stream }).on('line', line => {
            log.push(line);
            if (log.length > 20) log.shift();
            const match = line.match(/Tomcat started on port\s+(\d+)/i);
            if (match) baseUrl = 'http://127.0.0.1:' + match[1];
        });
    }
    const stop = () => child.kill();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
        console.log('Starting a temporary sensor server and SQLite database...');
        const deadline = Date.now() + 90000;
        while (true) {
            if (launchError) throw launchError;
            if (child.exitCode !== null || child.signalCode || Date.now() >= deadline) {
                throw new Error(`The temporary server did not start.\n${log.join('\n')}`);
            }
            if (baseUrl) {
                // Tomcat can accept requests before the application finishes seeding the demo account.
                const probe = sessionClient(baseUrl);
                try {
                    await probe.post('/api/login', demoAccount);
                    await probe.post('/api/logout');
                    break;
                } catch {
                    // Retry while the database is being initialized.
                }
            }
            await delay(250);
        }
        await exerciseApi(baseUrl, demoAccount, key);
    } finally {
        stop();
        const force = setTimeout(() => child.kill('SIGKILL'), 5000);
        force.unref();
        await closed;
        clearTimeout(force);
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
}

async function main() {
    const { values } = parseArgs({ options: {
        'base-url': { type: 'string' }, jar: { type: 'string' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) {
        console.log(`Sensor platform HTTP checks (Node 20+)

  node test.js                   Test the bootJar in build/libs against temporary SQLite.
  node test.js --jar <path>      Test a specific executable JAR (Java on PATH or in JAVA_HOME).
  node test.js --base-url <url>  Test a running dashboard, login, API reads and method handling.

Build the executable JAR with gradlew.bat bootJar on Windows or ./gradlew bootJar on Unix.
For a running server, set SENSOR_TEST_EMAIL and SENSOR_TEST_PASSWORD to override the demo login.
Successful ingest and rollback checks run only with a temporary server.`);
        return;
    }
    if (values['base-url'] !== undefined) {
        if (values.jar !== undefined) throw new Error('Choose either --jar or --base-url.');
        const url = new URL(values['base-url']);
        if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash) throw new Error('Use an HTTP(S) base URL without a query or fragment.');
        console.log('Running existing-server checks (successful ingest tests require the isolated JAR mode).');
        await exerciseApi(url.href.replace(/\/$/, ''), {
            email: process.env.SENSOR_TEST_EMAIL ?? demoAccount.email,
            password: process.env.SENSOR_TEST_PASSWORD ?? demoAccount.password,
        });
    } else {
        await runIsolated(values.jar ? path.resolve(values.jar) : await bootJar());
    }
    console.log(`\n${passed} checks passed.`);
}

main().catch(error => {
    console.error(`FAIL  ${error.message}`);
    process.exitCode = 1;
});
