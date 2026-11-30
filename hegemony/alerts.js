'use strict';

const hegemonyAlerts = (() => {
  const storageKey = 'hegemony-alerts-v1';
  const hour = 3600000;
  const button = document.getElementById('alerts-button');
  const panel = document.getElementById('alerts-panel');
  const list = document.getElementById('alerts-list');
  const badge = document.getElementById('alerts-badge');
  const desktop = document.getElementById('alerts-desktop');
  const status = document.getElementById('alerts-status');
  let state = readState();

  function readState() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      if (saved?.values && Array.isArray(saved.history)) return saved;
    } catch {}
    return { values: {}, history: [], readAt: 0, desktop: false };
  }

  function save() {
    try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch {}
  }

  function sync() {
    try { if (localStorage.getItem(storageKey)) state = readState(); } catch {}
  }

  function desktopEnabled() {
    return state.desktop && window.Notification?.permission === 'granted';
  }

  function render() {
    const unread = state.history.filter(alert => alert.at > state.readAt).length;
    badge.hidden = !unread;
    badge.textContent = unread;
    button.setAttribute('aria-label', unread ? `Alerts, ${unread} unread` : 'Alerts');
    const permission = window.Notification?.permission;
    desktop.disabled = !permission || permission === 'denied';
    desktop.textContent = desktopEnabled() ? 'Turn off desktop alerts' : 'Enable desktop alerts';
    status.textContent = permission === 'denied' ? 'Desktop notifications are blocked in this browser.'
      : !permission ? 'This browser does not support desktop notifications.'
      : 'Desktop notifications work while HEGEMONY is open.';

    list.replaceChildren();
    if (!state.history.length) {
      const empty = document.createElement('li');
      empty.textContent = 'No significant changes detected yet. The first successful checks establish a baseline.';
      list.append(empty);
      return;
    }
    for (const alert of state.history) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = alert.href;
      link.textContent = alert.title;
      if (alert.href.startsWith('https://')) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      const detail = document.createElement('p');
      detail.textContent = alert.detail;
      const time = document.createElement('time');
      time.dateTime = new Date(alert.at).toISOString();
      time.textContent = new Date(alert.at).toLocaleString('en-US');
      item.append(link, detail, time);
      list.append(item);
    }
  }

  function setOpen(open) {
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) {
      sync();
      state.readAt = Date.now();
      save();
      render();
    }
  }

  button.addEventListener('click', () => setOpen(panel.hidden));
  document.getElementById('alerts-close').addEventListener('click', () => {
    setOpen(false);
    button.focus();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) {
      setOpen(false);
      button.focus();
    }
  });
  panel.addEventListener('click', event => {
    if (event.target.closest('a')) setOpen(false);
  });
  desktop.addEventListener('click', async () => {
    sync();
    if (desktopEnabled()) {
      state.desktop = false;
    } else {
      let permission;
      try { permission = await Notification.requestPermission(); } catch {}
      sync();
      state.desktop = permission === 'granted';
    }
    save();
    render();
  });
  window.addEventListener('storage', event => {
    if (event.key === storageKey) {
      state = readState();
      render();
    }
  });

  function observe(observedAt, signals) {
    const stamp = Date.parse(observedAt);
    if (!Number.isFinite(stamp) || !signals.length) return;
    sync();
    const now = Date.now();
    for (const [key, previous] of Object.entries(state.values)) {
      if (previous.stamp < now - 48 * hour) delete state.values[key];
    }
    const changes = [];
    for (const signal of signals) {
      const previous = state.values[signal.key];
      if (previous && stamp <= previous.stamp) continue;
      const before = previous?.value;
      const changed = previous && stamp - previous.stamp <= 6 * hour
        && now - (previous.alertAt || 0) >= hour && signal.significant(before);
      state.values[signal.key] = { value: signal.value, stamp, alertAt: changed ? now : previous?.alertAt };
      if (!changed) continue;
      changes.push({
        title: signal.title,
        detail: signal.detail(before),
        href: signal.href,
        at: now,
      });
    }
    if (changes.length) {
      state.history = [...changes, ...state.history].slice(0, 50);
      if (!panel.hidden) state.readAt = now;
    }
    save();
    if (!changes.length) return;
    render();
    if (desktopEnabled()) {
      const first = changes[0];
      try {
        const notification = new Notification(changes.length === 1 ? first.title : `HEGEMONY · ${changes.length} alerts`, {
          body: changes.length === 1 ? first.detail : changes.map(alert => alert.title).join(' · '),
          icon: '/logo.svg',
        });
        notification.onclick = () => {
          window.focus();
          setOpen(true);
          notification.close();
        };
      } catch {}
    }
  }

  function tension(feed, name) {
    const signals = (feed.pairs || []).filter(pair => !pair.error && pair.count >= 12 && Number.isFinite(pair.score))
      .map(({ a, b, score }) => ({
        key: `tension:${a}:${b}`,
        value: score,
        title: `${name(a)} – ${name(b)}: news tension shifted`,
        detail: previous => `${previous} → ${score} out of 100 · Google News, 3-day headline measure`,
        significant: previous => Math.abs(score - previous) >= 15,
        href: '#camps',
      }));
    observe(feed.retrievedAt, signals);
  }

  function activity(feed, name, countryCodes) {
    const retrievedAt = Date.parse(feed.retrievedAt);
    if (!Number.isFinite(retrievedAt)) return;
    const powers = (feed.powers || []).filter(power => !power.error && power.count > 0);
    if (powers.length < 4) return;
    const sources = powers.map(power => `${power.power}:${power.source}`).sort().join(',');
    const countries = new Map(countryCodes.map(country => [country, new Set()]));
    for (const power of powers) {
      for (const story of power.items || []) {
        const publishedAt = Date.parse(story.date);
        if (story.stance !== 'conf' || !story.title || !Number.isFinite(publishedAt)
          || publishedAt < retrievedAt - 48 * hour || publishedAt > retrievedAt) continue;
        const headline = story.title.trim().toLowerCase();
        for (const country of story.targets || []) {
          if (!countries.has(country)) countries.set(country, new Set());
          countries.get(country).add(headline);
        }
      }
    }
    const signals = [...countries].map(([country, headlines]) => ({
      key: `activity:${sources}:${country}`,
      value: headlines.size,
      title: `${name(country)}: more confrontational headlines`,
      detail: previous => `${previous} → ${headlines.size} distinct stories in the 48-hour activity feed`,
      significant: previous => headlines.size - previous >= 8 && headlines.size >= previous * 1.5,
      href: '#live',
    }));
    observe(feed.retrievedAt, signals);
  }

  function odds(feed) {
    const signals = (feed.events || []).flatMap(event => {
      if (!event.url?.startsWith('https://polymarket.com/event/')) return [];
      return (event.markets || []).filter(market => Number.isFinite(market.p) && market.p >= 0 && market.p <= 1)
        .map(market => ({
          key: `odds:${event.url}:${market.q}`,
          value: market.p,
          title: event.title,
          detail: previous => `${market.q} · ${Math.round(previous * 100)}% → ${Math.round(market.p * 100)}% market-implied odds · Polymarket`,
          significant: previous => Math.abs(market.p - previous) >= 0.1 - Number.EPSILON,
          href: event.url,
        }));
    });
    observe(feed.retrievedAt, signals);
  }

  render();
  return { activity, tension, odds, desktopEnabled };
})();
