'use strict';

const { performance } = require('perf_hooks');

const DEFAULT_TIME_ZONE = 'Asia/Singapore';

function roundMs(value) {
    return Number(value.toFixed(3));
}

function localTimestamp(date, timeZone) {
    date = date || new Date();
    timeZone = timeZone || process.env.LOG_TIME_ZONE || DEFAULT_TIME_ZONE;

    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    }).formatToParts(date).reduce((acc, part) => {
        acc[part.type] = part.value;
        return acc;
    }, {});

    const offset = timeZone === DEFAULT_TIME_ZONE ? '+08:00' : '';
    return parts.year + '-' + parts.month + '-' + parts.day + 'T' +
        parts.hour + ':' + parts.minute + ':' + parts.second + offset;
}

function createTimer(label) {
    const startedAtMono = performance.now();
    const startedAtEpoch = Date.now();

    return {
        label: label || null,
        startedAtMs: startedAtEpoch,
        startedAt: new Date(startedAtEpoch).toISOString(),
        startedAtLocal: localTimestamp(new Date(startedAtEpoch)),
        elapsedMs: function() {
            return roundMs(performance.now() - startedAtMono);
        },
        stop: function(extra) {
            return Object.assign({
                label: label || null,
                startedAtMs: startedAtEpoch,
                startedAtLocal: localTimestamp(new Date(startedAtEpoch)),
                endedAtLocal: localTimestamp(),
                durationMs: roundMs(performance.now() - startedAtMono)
            }, extra || {});
        }
    };
}

async function measure(label, fn) {
    const timer = createTimer(label);
    try {
        const value = await fn();
        return timer.stop({ ok: true, value: value });
    } catch (err) {
        const measured = timer.stop({
            ok: false,
            error: err && err.message ? err.message : String(err)
        });
        measured.thrown = err;
        return measured;
    }
}

module.exports = {
    DEFAULT_TIME_ZONE,
    localTimestamp,
    createTimer,
    measure,
    roundMs
};
