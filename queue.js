// Use a recent median so one forgotten "done" doesn't skew the whole queue.
function recentDurations(tickets, services) {
  const samples = new Map();
  for (const row of tickets) {
    const baseline = services.get(row.service_id);
    if (!row.started || !baseline) continue;
    const minutes = (row.closed - row.started) / 60000;
    if (minutes < baseline / 3 || minutes > baseline * 3) continue;
    const key = row.user + "/" + row.service_id;
    if (!samples.has(key)) samples.set(key, []);
    const values = samples.get(key);
    if (values.length < 15) values.push(minutes);
  }
  const durations = new Map();
  for (const [key, values] of samples) {
    if (values.length < 5) continue;
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    const median = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
    durations.set(key, Math.round(median));
  }
  return durations;
}

function estimate(barber, rows, count, services, breakUntil, durations = new Map(), now = Date.now()) {
  let wait = 0,
    countdown = 0;
  const pause = Math.max(0, (breakUntil || 0) - now);
  for (const row of rows.slice(0, count)) {
    const minutes =
      durations.get(barber.user + "/" + row.service_id) || services.get(row.service_id) || barber.minutes;
    const elapsed = row.started ? Math.max(0, now - row.started) : 0;
    const remaining = Math.max(minutes * 60000 - elapsed, 60000);
    wait += remaining;
    if (row.started) countdown = remaining - 60000;
  }
  wait += pause;
  return { count, countdown, pause, wait: Math.ceil(wait / 60000), eta: now + wait };
}

function fastest(barbers) {
  return barbers.filter((b) => b.open).sort((a, b) => a.eta - b.eta || a.count - b.count)[0]?.user ?? null;
}

module.exports = { recentDurations, estimate, fastest };
