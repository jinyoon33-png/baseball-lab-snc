const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const sources = ['data.js', 'pitch-form.js', 'app.js'].map(name => readFileSync(join(__dirname, '../site', name), 'utf8'));
const KEY = 'pLDB_v4_5';
const encoder = new TextEncoder();
const uuid = n => 'abcdefab-1234-4321-abcd-' + n.toString(16).padStart(12, '0');
const summary = (n = 1, angle = 0) => ({
    format: 'pitch-form-summary', version: 1, id: uuid(n), recordedOn: '2024-02-29', methodVersion: 1,
    throwingHand: 'right', cameraSide: 'throwing-arm', sourceMirrored: false,
    landing: { frameNumber: 1, ptsUs: 0, selection: 'manual-confirmed' }, leadKneeFlexionDeg: angle
});
const record = (n, angle) => ({ summary: summary(n, angle), note: 'coach note' });
const player = n => ({
    id: uuid(1000 + n), name: 'Player ' + n, type: '투수', age: '성인', week: 1,
    weekStartDate: '2024-02-29', maxVelo: 122, avgVelo: 120, rpm: 2000,
    performanceHistory: [{ date: '2024-02-29', maxVelo: 122, rpm: 2000 }],
    dailyCompletion: { 0: { completed: true, workload: 24, rpe: 4, pitchCount: 6, exercises: ['A'] } },
    workloadHistory: [{ date: '2024-02-29', workload: 24, rpe: 4, pitchCount: 6 }]
});
const bytes = value => encoder.encode(JSON.stringify(value));
const envelope = (players, version = 2) => ({ storageKey: KEY, backupVersion: 'pldb-backup-v' + version, players });

function app(seed) {
    const elements = new Map();
    const readers = [];
    const alerts = [];
    function element(id) {
        if (!elements.has(id)) elements.set(id, {
            id, value: '', textContent: '', dataset: {}, hidden: true,
            focus() {}, click() {}, classList: { add() {}, remove() {} },
            isConnected: true, offsetParent: {}, children: [],
            append(...nodes) { this.children.push(...nodes); },
            replaceChildren(...nodes) { this.children = nodes; },
            setAttribute() {}, querySelector() { return null; }, addEventListener() {}
        });
        return elements.get(id);
    }
    let stored = seed === undefined ? null : JSON.stringify(seed);
    let rejectWrite = false;
    class Reader {
        static LOADING = 1;
        readAsArrayBuffer(file) { this.readyState = 1; this.result = file.bytes.buffer; readers.push(this); }
        abort() { this.readyState = 2; this.aborted = true; }
        finish() { this.readyState = 2; this.onload(); }
    }
    const context = vm.createContext({
        window: {}, ArrayBuffer, Blob, FileReader: Reader, TextDecoder, structuredClone, crypto,
        console: { error() {} }, document: {
            getElementById(id) { return id === 'backupStorageStatus' ? null : element(id); },
            createElement() { return element(Symbol()); },
            querySelectorAll() { return []; }
        },
        localStorage: {
            getItem(key) { return key === KEY ? stored : null; },
            setItem(key, value) {
                if (key !== KEY) return;
                if (rejectWrite) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
                stored = value;
            }
        },
        alertStub: message => alerts.push(message)
    });
    for (const source of sources) vm.runInContext(source, context);
    const run = source => vm.runInContext(source, context);
    run('customAlert = alertStub; renderPlayerList = () => {};');
    const apis = run('({ PitchForm, prepareBackupDownload, parseRestoreBackup, finalizeRestorePlayers, openPitchForm, _closePitchForm, _handlePitchFormFile, _handlePitchFormSave, _handlePitchFormClick, buildRestoreConfirmMessage, saveDB })');
    return {
        ...apis, run, element, readers, alerts, get stored() { return stored; },
        set rejectWrite(value) { rejectWrite = value; },
        set externalStorage(value) { stored = JSON.stringify(value); },
        select(value) {
            const contents = bytes(value);
            apis._handlePitchFormFile({ target: { files: [{ size: contents.length, bytes: contents }], value: 'selected' } });
            return readers.at(-1);
        },
        save() { apis._handlePitchFormSave({ preventDefault() {} }); },
        click(action, recordId) {
            const button = { dataset: { pitchFormAction: action, recordId } };
            apis._handlePitchFormClick({ target: { closest: () => button } });
        }
    };
}

test('the analyzer summary contract preserves 0, null, leap days, and the exact 64 KiB boundary', () => {
    const { PitchForm } = app();
    const today = '2024-03-01';
    for (const angle of [0, 12.7, 180, null]) {
        const text = JSON.stringify(summary(1, angle));
        const inclusive = text.padEnd(PitchForm.FILE_MAX_BYTES);
        assert.equal(PitchForm.readSummary(encoder.encode(inclusive).buffer, today).leadKneeFlexionDeg, angle);
        assert.equal(PitchForm.readSummary(encoder.encode(inclusive + ' ').buffer, today), null);
    }
});

test('summary validation rejects invalid dates, keys, numeric values, versions, UUIDs and UTF-8', () => {
    const { PitchForm } = app();
    const today = '2024-03-01';
    const invalid = [
        { recordedOn: '2024-03-02' }, { recordedOn: '2023-02-29' }, { recordedOn: '1900-02-29' },
        { recordedOn: '2024-04-31' }, { recordedOn: '0000-01-01' }, { recordedOn: '2024-02-29\n' },
        { recordedOn: '2024-2-29' }, { version: '1' }, { methodVersion: 2 }, { id: uuid(1) + '\n' },
        { id: '00000000-0000-0000-0000-000000000000' }, { playerId: uuid(2) },
        { sourceMirrored: 0 }, { cameraSide: 'left' }, { throwingHand: 'R' },
        { leadKneeFlexionDeg: '' }, { leadKneeFlexionDeg: 23.05 }, { leadKneeFlexionDeg: 181 },
        { landing: { ...summary().landing, frameNumber: 0 } },
        { landing: { ...summary().landing, ptsUs: Number.MAX_SAFE_INTEGER + 1 } },
        { landing: { ...summary().landing, image: 'not allowed' } }
    ];
    for (const override of invalid) assert.equal(PitchForm.readSummary(bytes({ ...summary(), ...override }).buffer, today), null);
    const missing = summary();
    delete missing.leadKneeFlexionDeg;
    assert.equal(PitchForm.readSummary(bytes(missing).buffer, today), null);
    const repeated = JSON.stringify(summary()).replace('"version":1', '"v\\u0065rsion":2,"version":1');
    assert.equal(PitchForm.readSummary(encoder.encode(repeated).buffer, today), null);
    assert.equal(PitchForm.readSummary(new Uint8Array([0xc0, 0xaf]).buffer, today), null);
});

test('a produced v2 Blob round trips into fresh storage with legacy histories and form data intact', async () => {
    const seed = [{ ...player(1), pitchFormHistory: [record(1), record(2, null)] }, { ...player(2), type: '타자' }];
    const original = app(seed);
    const { payload, blob } = original.prepareBackupDownload();
    assert.equal(payload.backupVersion, 'pldb-backup-v2');
    const fresh = app();
    const restored = fresh.parseRestoreBackup(await blob.arrayBuffer());
    assert.ok(restored.isV2);
    assert.match(fresh.buildRestoreConfirmMessage(restored.players), /투구 폼 0건[\s\S]*투구 폼 2건/);
    fresh.finalizeRestorePlayers(restored.players, restored.isV2);
    const [p, batter] = JSON.parse(fresh.stored);
    for (const key of ['dailyCompletion', 'workloadHistory', 'performanceHistory', 'weekStartDate', 'maxVelo', 'rpm', 'pitchFormHistory']) {
        assert.deepEqual(p[key], seed[0][key], key);
    }
    assert.equal(Object.hasOwn(batter, 'pitchFormHistory'), false);
    assert.equal(app(JSON.parse(fresh.stored)).run('PitchForm.history(players[0]).length'), 2);
    fresh.rejectWrite = true;
    fresh.finalizeRestorePlayers([{ ...player(3), pitchFormHistory: [record(3)] }], true);
    assert.equal(JSON.parse(fresh.stored)[0].id, p.id);
    assert.equal(fresh.run('players[0].id'), p.id);
});

test('v1 and raw remain compatible, but neither silently drops a form history', async () => {
    const old = { ...player(1), id: 'legacy-id' };
    const original = app([old]);
    const { payload, blob } = original.prepareBackupDownload();
    assert.equal(payload.backupVersion, 'pldb-backup-v1');
    assert.match(await blob.text(), /\n  "app"/);
    assert.ok(original.parseRestoreBackup(await blob.arrayBuffer()).players);
    for (const format of [x => x, x => envelope(x, 1)]) {
        const result = original.parseRestoreBackup(bytes(format([null, old])));
        assert.equal(result.players.length, 1);
        assert.notEqual(result.players[0].id, 'legacy-id');
        assert.ok(original.parseRestoreBackup(bytes(format([{ ...old, pitchFormHistory: [record(1)] }]))).error);
    }
    const withUtf16Bom = Buffer.from('\ufeff' + JSON.stringify([old]), 'utf16le');
    assert.ok(original.parseRestoreBackup(withUtf16Bom).players);
    assert.ok(original.parseRestoreBackup(bytes(envelope([old], 3))).error);
});

test('v2 rejects malformed records, mislinked players, duplicates and player or file limits', () => {
    const { parseRestoreBackup, prepareBackupDownload } = app();
    const withForms = { ...player(1), pitchFormHistory: [record(1)] };
    const parse = entries => parseRestoreBackup(bytes(envelope(entries)));
    for (const entries of [
        [withForms, null], [{ ...withForms, type: '타자' }], [{ ...withForms, type: null }],
        [{ ...withForms, pitchFormHistory: null }],
        [{ ...withForms, pitchFormHistory: [{ ...record(1), note: 'x'.repeat(201) }] }],
        [{ ...withForms, pitchFormHistory: [{ ...record(1), playerId: withForms.id }] }],
        [{ ...withForms, pitchFormHistory: [{ ...record(1), summary: { ...summary(), id: 'bad' } }] }],
        [{ ...withForms, pitchFormHistory: Array.from({ length: 101 }, (_, i) => record(i)) }],
        [withForms, { ...player(2), id: withForms.id.toUpperCase() }],
        [withForms, { ...player(2), pitchFormHistory: [{ ...record(1), summary: { ...summary(), id: uuid(1).toUpperCase() } }] }],
        [withForms, ...Array.from({ length: 50 }, (_, i) => player(i + 2))]
    ]) {
        assert.ok(parse(entries).error);
        assert.ok(prepareBackupDownload(entries).error);
    }
    const complete = [{ ...withForms, pitchFormHistory: Array.from({ length: 100 }, (_, i) => record(i)) },
        ...Array.from({ length: 49 }, (_, i) => player(i + 2))];
    assert.equal(parse(complete).players.length, 50);
    assert.ok(prepareBackupDownload(complete).blob);
    const oversized = { ...player(2), goal: '한'.repeat(1800000) };
    assert.match(prepareBackupDownload([withForms, oversized]).error, /5MB/);
    assert.match(parse([withForms, oversized]).error, /5MB/);
    assert.ok(prepareBackupDownload([oversized]).blob);
    const repeated = JSON.stringify(envelope([withForms])).replace('"methodVersion":1', '"methodVersion":2,"methodVersion":1');
    assert.ok(parseRestoreBackup(encoder.encode(repeated)).error);
});

test('large v2 backups round trip below the cap and are refused if restore defaults cross the cap', async () => {
    const base = { id: uuid(400), type: '투수', name: 'Player', age: '성인', week: 1, pitchFormHistory: [record(1)], goal: '' };
    const a = app();
    const { blob: empty } = a.prepareBackupDownload([base]);
    const rawBoundary = { ...base, goal: 'a'.repeat(5 * 1024 * 1024 - empty.size) };
    assert.match(a.prepareBackupDownload([rawBoundary]).error, /5MB/);
    const { blob } = a.prepareBackupDownload([{ ...base, goal: '한'.repeat(1700000) }]);
    assert.ok(blob);
    const restored = a.parseRestoreBackup(await blob.arrayBuffer());
    assert.ok(restored.isV2);
    a.finalizeRestorePlayers(restored.players, true);
    assert.equal(JSON.parse(a.stored)[0].pitchFormHistory[0].summary.id, uuid(1));
});

test('replace, close, and cancel invalidate pending imports without changing storage', () => {
    const a = app([player(1)]);
    const before = a.stored;
    a.openPitchForm(player(1).id);
    const oldRead = a.select(summary(1));
    const newRead = a.select(summary(2));
    oldRead.finish();
    assert.ok(oldRead.aborted);
    assert.equal(a.run('_pitchFormSession.summary'), null);
    newRead.finish();
    assert.equal(a.run('_pitchFormSession.summary.id'), uuid(2));
    a.click('back');
    a.save();
    assert.equal(a.stored, before);
    const stale = a.select(summary(3));
    a._closePitchForm();
    a.openPitchForm(player(1).id);
    stale.finish();
    assert.ok(stale.aborted);
    assert.equal(a.run('_pitchFormSession.summary'), null);
    assert.equal(a.stored, before);
});

test('save rechecks current pitcher, case-insensitive ownership, and bounds; consecutive save commits once', () => {
    const a = app([player(1), player(2), { ...player(3), type: '타자' }]);
    a.openPitchForm(player(3).id);
    assert.equal(a.run('_pitchFormSession'), null);
    a.openPitchForm(player(1).id);
    a.select(summary(1)).finish();
    const before = a.stored;
    a.run("players[0].type = '타자'");
    a.save();
    assert.match(a.element('pitchFormError').textContent, /선수 정보/);
    assert.equal(a.stored, before);
    a.run("players[0].type = '투수'");
    a.element('pitchFormNote').value = 'x'.repeat(201);
    a.save();
    assert.equal(a.stored, before);
    a.element('pitchFormNote').value = 'test note';
    a.save();
    a.save();
    assert.equal(JSON.parse(a.stored)[0].pitchFormHistory.length, 1);
    a.select({ ...summary(1), id: uuid(1).toUpperCase() }).finish();
    assert.match(a.element('pitchFormError').textContent, /이미 저장/);
    a._closePitchForm();
    a.openPitchForm(player(2).id);
    a.select({ ...summary(1), id: uuid(1).toUpperCase() }).finish();
    assert.match(a.element('pitchFormError').textContent, /다른 선수/);
    assert.equal(Object.hasOwn(JSON.parse(a.stored)[1], 'pitchFormHistory'), false);
});

test('write failures roll back import and deletion; deleting the last record uses v1 again', () => {
    const a = app([player(1)]);
    const before = a.stored;
    a.openPitchForm(player(1).id);
    a.select(summary()).finish();
    a.rejectWrite = true;
    a.save();
    assert.equal(a.stored, before);
    assert.equal(a.run("Object.hasOwn(players[0], 'pitchFormHistory')"), false);
    assert.equal(a.element('pitchFormPreview').hidden, false);
    a.rejectWrite = false;
    a.save();
    const stored = a.stored;
    a.click('delete', uuid(1));
    a.click('back');
    assert.equal(a.stored, stored);
    a.click('delete', uuid(1));
    a.rejectWrite = true;
    a.click('confirm-delete');
    assert.equal(a.stored, stored);
    assert.equal(a.run('players[0].pitchFormHistory.length'), 1);
    a.rejectWrite = false;
    a.click('confirm-delete');
    assert.equal(a.prepareBackupDownload().payload.backupVersion, 'pldb-backup-v1');
    assert.equal(Object.hasOwn(JSON.parse(a.stored)[0], 'pitchFormHistory'), false);
});

test('first form is rejected for a legacy roster outside v2 limits; legacy saves still work', () => {
    const a = app(Array.from({ length: 51 }, (_, i) => player(i + 1)));
    assert.ok(a.saveDB());
    assert.equal(a.prepareBackupDownload().payload.backupVersion, 'pldb-backup-v1');
    a.openPitchForm(player(1).id);
    a.select(summary()).finish();
    const before = a.stored;
    a.save();
    assert.match(a.element('pitchFormError').textContent, /50명/);
    assert.equal(a.stored, before);
    assert.equal(a.run("Object.hasOwn(players[0], 'pitchFormHistory')"), false);
});

test('a stale form tab does not overwrite data written by another tab', () => {
    const a = app([player(1)]);
    a.openPitchForm(player(1).id);
    a.select(summary()).finish();
    a.externalStorage = [player(2)];
    a.save();
    assert.match(a.element('pitchFormError').textContent, /다른 탭/);
    assert.equal(JSON.parse(a.stored)[0].id, player(2).id);
});

test('general edits and restores cannot overwrite new form records from another tab', () => {
    const latest = [{ ...player(1), pitchFormHistory: [record(1)] }];
    const legacyBackup = [player(2)];
    const stale = app([player(1)]);
    stale.externalStorage = latest;
    assert.equal(stale.saveDB(), false);
    stale.finalizeRestorePlayers(structuredClone(legacyBackup));
    assert.equal(stale.run('players[0].id'), player(1).id);
    assert.deepEqual(JSON.parse(stale.stored), latest);
    assert.match(stale.alerts.at(-1), /다른 탭/);

    const staleWithForms = app(latest);
    staleWithForms.externalStorage = [player(3)];
    staleWithForms.finalizeRestorePlayers(structuredClone(legacyBackup));
    assert.equal(JSON.parse(staleWithForms.stored)[0].id, player(3).id);
    assert.match(staleWithForms.alerts.at(-1), /다른 탭/);

    const refreshed = app(latest);
    refreshed.finalizeRestorePlayers(structuredClone(legacyBackup));
    assert.equal(JSON.parse(refreshed.stored)[0].id, player(2).id);
    assert.match(refreshed.alerts.at(-1), /복원이 완료/);

    const legacy = app([player(1)]);
    legacy.externalStorage = legacyBackup;
    assert.ok(legacy.saveDB());
});
