const PitchForm = (() => {
    const FILE_MAX_BYTES = 64 * 1024;
    const MAX_RECORDS = 100;
    const MAX_NOTE_LENGTH = 200;
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const SUMMARY_KEYS = ['format', 'version', 'id', 'recordedOn', 'methodVersion', 'throwingHand',
        'cameraSide', 'sourceMirrored', 'landing', 'leadKneeFlexionDeg'];
    const LANDING_KEYS = ['frameNumber', 'ptsUs', 'selection'];
    const owns = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

    function hasExactKeys(value, keys) {
        return value !== null && typeof value === 'object' && !Array.isArray(value) &&
            Object.keys(value).length === keys.length && keys.every(key => owns(value, key));
    }

    function validDate(value, today) {
        if (typeof value !== 'string' || value.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value > today) return false;
        const [year, month, day] = value.split('-').map(Number);
        const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
        return year > 0 && day >= 1 && day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
    }

    function validSummary(summary, today) {
        if (!hasExactKeys(summary, SUMMARY_KEYS)) return false;
        const { landing, leadKneeFlexionDeg: angle } = summary;
        return summary.format === 'pitch-form-summary' && summary.version === 1 &&
            typeof summary.id === 'string' && summary.id.length === 36 && UUID.test(summary.id) &&
            validDate(summary.recordedOn, today) && summary.methodVersion === 1 &&
            ['left', 'right'].includes(summary.throwingHand) &&
            ['throwing-arm', 'glove-arm'].includes(summary.cameraSide) && typeof summary.sourceMirrored === 'boolean' &&
            hasExactKeys(landing, LANDING_KEYS) && Number.isSafeInteger(landing.frameNumber) && landing.frameNumber >= 1 &&
            Number.isSafeInteger(landing.ptsUs) && landing.ptsUs >= 0 && ['auto-confirmed', 'manual-confirmed'].includes(landing.selection) &&
            (angle === null || (Number.isFinite(angle) && angle >= 0 && angle <= 180 && angle === Math.round(angle * 10) / 10));
    }

    // Use only after JSON.parse: this additionally rejects repeated property names, including escaped aliases.
    function hasUniqueJsonKeys(raw) {
        const colon = /\s*:/y;
        const stack = [];
        for (let i = 0; i < raw.length; i++) {
            const token = raw[i];
            if (token === '{' || token === '[') stack.push(token === '{' ? new Set() : null);
            else if (token === '}' || token === ']') stack.pop();
            else if (token === '"') {
                const start = i++;
                for (; raw[i] !== '"'; i++) {
                    if (raw[i] === '\\') i++;
                }
                const keys = stack[stack.length - 1];
                colon.lastIndex = i + 1;
                if (!keys || !colon.test(raw)) continue;
                const key = JSON.parse(raw.slice(start, i + 1));
                if (keys.has(key)) return false;
                keys.add(key);
            }
        }
        return true;
    }

    function readSummary(bytes, today) {
        if (!(bytes instanceof ArrayBuffer) || !bytes.byteLength || bytes.byteLength > FILE_MAX_BYTES) return null;
        try {
            const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
            const summary = JSON.parse(raw);
            return validSummary(summary, today) && hasUniqueJsonKeys(raw) ? summary : null;
        } catch (_) {
            return null;
        }
    }

    const history = player => Array.isArray(player?.pitchFormHistory) ? player.pitchFormHistory : [];
    const isPitcher = player => !!player && (player.type || '투수') === '투수';
    const validNote = note => typeof note === 'string' && note.length <= MAX_NOTE_LENGTH;
    const hasHistoryData = list => list.some(player => player && owns(player, 'pitchFormHistory') &&
        (!Array.isArray(player.pitchFormHistory) || player.pitchFormHistory.length > 0));

    function validateHistories(list, today) {
        const seen = new Set();
        for (const player of list) {
            if (!owns(player, 'pitchFormHistory')) continue;
            const records = player.pitchFormHistory;
            if (!Array.isArray(records) || records.length > MAX_RECORDS || (records.length && player.type !== '투수')) return false;
            for (const entry of records) {
                if (!hasExactKeys(entry, ['summary', 'note']) || !validSummary(entry.summary, today) || !validNote(entry.note)) return false;
                const key = entry.summary.id.toLowerCase();
                if (seen.has(key)) return false;
                seen.add(key);
            }
        }
        return true;
    }

    return Object.freeze({ FILE_MAX_BYTES, MAX_RECORDS, readSummary, validSummary, history, isPitcher,
        hasHistoryData, validateHistories, hasUniqueJsonKeys, validNote });
})();
