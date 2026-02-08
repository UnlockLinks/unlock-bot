// full_bot.js
const { Telegraf } = require('telegraf');
const fs = require('fs');
const crypto = require('crypto');
const axios = require('axios');

// --- 1. CONFIGURATION ---
const BOT_TOKEN = '8480603280:AAFdj9tP8FveikvyM6T8N4vMCBxRykgD_kE';
const CHANNEL_ID = -1003777275231;
const GITHUB_BASE = 'https://unlocklinks.github.io/Linkshub';
const FIREBASE_URL = 'https://unlocklinks-default-rtdb.firebaseio.com/links';
const LAST_USER_PATH = 'last_user.json';

const bot = new Telegraf(BOT_TOKEN);

const PATHS = {
  monetag: 'monetag.json',
  day: 'day.json',
  times: 'times.json',
  dayMeta: 'day_meta.json',
  google: 'google.json',
  linkMap: 'link_map.json'
};

// --- 2. STATE (per-user) ---
const userStates = new Map();
let monetagLinks = [];
let dayLinks = [];
let timesConfig = null;
let lastUserId = null;
let isPosting = false;

function getUserState(userId) {
  if (!userStates.has(userId)) {
    userStates.set(userId, {
      awaitingMonetagCount: false,
      awaitingMonetagLinks: false,
      awaitingDayLinks: false,
      awaitingTimesCount: false,
      awaitingSlotCounts: false,
      awaitingTimesValues: false,
      awaitingGoogleUrl: false,
      awaitingGoogleDesc: false,
      awaitingGoogleTime: false,
      awaitingCustomCount: false,
      awaitingCustomLinks: false,
      expectedCount: null,
      tempTimesTotal: null,
      tempTimesCounts: [],
      tempTimesIdx: 0,
      tempGoogleUrl: null,
      tempCustomPairs: []
    });
  }
  return userStates.get(userId);
}

function resetUserAwaiting(s) {
  s.awaitingMonetagCount = false;
  s.awaitingMonetagLinks = false;
  s.awaitingDayLinks = false;
  s.awaitingTimesCount = false;
  s.awaitingSlotCounts = false;
  s.awaitingTimesValues = false;
  s.awaitingGoogleUrl = false;
  s.awaitingGoogleDesc = false;
  s.awaitingGoogleTime = false;
  s.awaitingCustomCount = false;
  s.awaitingCustomLinks = false;
  s.expectedCount = null;
  s.tempTimesTotal = null;
  s.tempTimesCounts = [];
  s.tempTimesIdx = 0;
  s.tempGoogleUrl = null;
  s.tempCustomPairs = [];
}

// --- 3. HELPERS ---
const writeJsonAtomic = (filePath, data) => {
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, filePath);
};
const saveJson = (pathStr, data) => writeJsonAtomic(pathStr, data);
const loadJson = (pathStr) => (fs.existsSync(pathStr) ? JSON.parse(fs.readFileSync(pathStr)) : null);
const deleteFile = (pathStr) => { if (fs.existsSync(pathStr)) fs.unlinkSync(pathStr); };

const getNowSeconds = () => {
  const now = new Date();
  return now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
};

const parseTimeToSeconds = (input) => {
  const parts = input.trim().split(':').map(Number);
  if (parts.some(isNaN)) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 3600 + parts[1] * 60;
  return null;
};

const genId = (len = 5) => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += chars[bytes[i] % chars.length];
  return s;
};

function loadAll() {
  monetagLinks = loadJson(PATHS.monetag) || [];
  dayLinks = loadJson(PATHS.day) || [];
  timesConfig = loadJson(PATHS.times);
  const last = loadJson(LAST_USER_PATH);
  if (last && last.lastUserId) lastUserId = last.lastUserId;
}
loadAll();

function persistLastUserId(id) {
  try { saveJson(LAST_USER_PATH, { lastUserId: id }); } catch (e) {}
}

function buildCombinedTarget(monetag, targetLink) {
  if (!monetag) return targetLink;
  if (monetag.includes('{url}')) {
    return monetag.replace(/\{url\}/g, encodeURIComponent(targetLink));
  }
  try {
    const mUrl = new URL(monetag);
    if (!mUrl.searchParams.has('url')) mUrl.searchParams.append('url', targetLink);
    return mUrl.toString();
  } catch (e) {
    return monetag.endsWith('/') ? monetag + targetLink : monetag + '/' + targetLink;
  }
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// --- 4. COMMANDS ---
bot.hears(/Set monetag/i, (ctx) => {
  const s = getUserState(ctx.from.id);
  resetUserAwaiting(s);
  lastUserId = ctx.from.id;
  persistLastUserId(lastUserId);
  s.awaitingMonetagCount = true;
  ctx.reply('Step 1: Total links for a day?');
});

bot.hears(/Set day/i, (ctx) => {
  loadAll();
  if (monetagLinks.length === 0) return ctx.reply('❌ Set Monetag links first.');
  const s = getUserState(ctx.from.id);
  resetUserAwaiting(s);
  lastUserId = ctx.from.id;
  persistLastUserId(lastUserId);
  s.awaitingDayLinks = true;
  ctx.reply(`Step 2: Send ${monetagLinks.length * 2} lines (Description then Link).`);
});

bot.hears(/Set times/i, (ctx) => {
  loadAll();
  if (monetagLinks.length === 0) return ctx.reply('❌ Set Monetag links first.');
  const s = getUserState(ctx.from.id);
  resetUserAwaiting(s);
  lastUserId = ctx.from.id;
  persistLastUserId(lastUserId);
  s.awaitingTimesCount = true;
  ctx.reply('Step 3: How many slots per day?');
});

bot.hears(/Set google/i, (ctx) => {
  const s = getUserState(ctx.from.id);
  resetUserAwaiting(s);
  lastUserId = ctx.from.id;
  persistLastUserId(lastUserId);
  s.awaitingGoogleUrl = true;
  ctx.reply('Send URL for Google button.');
});

bot.hears(/Custom link/i, (ctx) => {
  loadAll();
  if (monetagLinks.length === 0) return ctx.reply('❌ Set Monetag links first.');
  const s = getUserState(ctx.from.id);
  resetUserAwaiting(s);
  lastUserId = ctx.from.id;
  persistLastUserId(lastUserId);
  s.awaitingCustomCount = true;
  ctx.reply('How many custom links will you send? (number)');
});

// Help: list available commands
bot.hears(/Help/i, (ctx) => {
  const helpText =
`Available commands:
• Set monetag — configure monetag links (controls number of links).
• Set day — submit descriptions + targets for the day (Description then Link).
• Set times — configure slots per day and the posting times.
• Set google — configure daily Google message (URL, description, time).
• Custom link — generate custom short links (sent to your inbox).
• Help — show this command list.`;
  try { ctx.reply(helpText); } catch (e) { /* ignore */ }
});

// --- 5. INPUT LOGIC ---
bot.on('text', async (ctx, next) => {
  const userId = ctx.from.id;
  const s = getUserState(userId);
  const msg = ctx.message.text.trim();

  // Monetag count
  if (s.awaitingMonetagCount) {
    const n = parseInt(msg);
    if (Number.isNaN(n) || n <= 0) {
      resetUserAwaiting(s);
      return ctx.reply('❌ Invalid number. Flow cancelled. Send "Set monetag" to start again.');
    }
    s.expectedCount = n;
    s.awaitingMonetagCount = false;
    s.awaitingMonetagLinks = true;
    return ctx.reply(`Send ${s.expectedCount} Monetag links (one per line).`);
  }

  // Monetag links
  if (s.awaitingMonetagLinks) {
    const links = msg.split('\n').map(l => l.trim()).filter(l => l.length > 5);
    if (links.length !== s.expectedCount) {
      return ctx.reply(`❌ Need ${s.expectedCount}.`);
    }
    monetagLinks = links;
    saveJson(PATHS.monetag, monetagLinks);
    resetUserAwaiting(s);
    return ctx.reply('✅ Monetag links saved.');
  }

  // Day links (Set day) — rotating monetag pointer used
  if (s.awaitingDayLinks) {
    const lines = msg.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    if (lines.length !== monetagLinks.length * 2) {
      return ctx.reply(`❌ Need ${monetagLinks.length * 2} lines.`);
    }

    const existingMap = loadJson(PATHS.linkMap) || {};
    const linkMap = { ...existingMap };
    const newDayLinks = [];

    // rotation pointer starts at first monetag
    let monetagPointer = 0;
    const monetagCount = monetagLinks.length || 0;

    for (let i = 0; i < lines.length; i += 2) {
      const description = lines[i];
      const targetLink = lines[i + 1];

      const monetag = monetagCount ? monetagLinks[monetagPointer] : null;
      monetagPointer = monetagCount ? (monetagPointer + 1) % monetagCount : 0;

      const combinedTarget = buildCombinedTarget(monetag, targetLink);

      let id; let attempts = 0; const MAX_ATTEMPTS = 1000;
      do {
        id = genId(5);
        attempts++;
        if (attempts >= MAX_ATTEMPTS) throw new Error('Unable to generate unique id, try again.');
      } while (linkMap[id]);

      const shortUrl = `${GITHUB_BASE}/${id}`;

      try {
        await axios.put(`${FIREBASE_URL}/${id}.json`, {
          m: monetag || null,
          mc: combinedTarget || targetLink,
          t: targetLink
        }, { timeout: 5000 });
      } catch (err) {
        resetUserAwaiting(s);
        return ctx.reply('❌ Failed to save mapping to Firebase. Flow cancelled.');
      }

      linkMap[id] = {
        monetag: monetag || null,
        target_original: targetLink,
        combined_target: combinedTarget,
        firebase_path: `${FIREBASE_URL}/${id}.json`,
        createdAt: Date.now()
      };

      newDayLinks.push({ description, finalLink: shortUrl, mapId: id });
    }

    saveJson(PATHS.linkMap, linkMap);
    dayLinks = newDayLinks;
    saveJson(PATHS.day, dayLinks);
    saveJson(PATHS.dayMeta, { ready: true });
    resetUserAwaiting(s);
    return ctx.reply('✅ New short unlock links (5-char ids) generated and saved. Waiting for next window...');
  }

  // Times: number of slots
  if (s.awaitingTimesCount) {
    const n = parseInt(msg);
    if (Number.isNaN(n) || n <= 0) {
      resetUserAwaiting(s);
      return ctx.reply('❌ Invalid number. Flow cancelled. Send "Set times" to start again.');
    }
    s.tempTimesTotal = n;
    s.tempTimesCounts = [];
    s.tempTimesIdx = 0;
    s.awaitingTimesCount = false;
    s.awaitingSlotCounts = true;
    return ctx.reply(`Links in slot 1?`);
  }

  // Times: counts per slot
  if (s.awaitingSlotCounts) {
    const count = parseInt(msg);
    if (Number.isNaN(count) || count < 0) {
      resetUserAwaiting(s);
      return ctx.reply('❌ Invalid number. Flow cancelled. Send "Set times" to start again.');
    }
    s.tempTimesCounts.push(count);
    s.tempTimesIdx++;
    if (s.tempTimesIdx < s.tempTimesTotal) {
      return ctx.reply(`Links in slot ${s.tempTimesIdx + 1}?`);
    } else {
      const sum = s.tempTimesCounts.reduce((a, b) => a + b, 0);
      if (sum !== monetagLinks.length) {
        resetUserAwaiting(s);
        return ctx.reply(`❌ Not possible. Total (${sum}) != Monetag (${monetagLinks.length}). Resetting...`);
      }
      s.awaitingSlotCounts = false;
      s.awaitingTimesValues = true;
      return ctx.reply(`Send ${s.tempTimesTotal} times (HH:MM:SS). Example: 06:00:00`);
    }
  }

  // Times: actual times -> enable real-day mode
  if (s.awaitingTimesValues) {
    const lines = msg.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    if (lines.length !== s.tempTimesTotal) {
      resetUserAwaiting(s);
      return ctx.reply(`❌ Need ${s.tempTimesTotal} times. Flow cancelled.`);
    }
    const secondsArray = lines.map(parseTimeToSeconds);
    if (secondsArray.includes(null)) {
      resetUserAwaiting(s);
      return ctx.reply('❌ Invalid format. Flow cancelled.');
    }

    const sortedTimes = secondsArray.sort((a, b) => a - b);
    const postedStatus = sortedTimes.map(() => false);

    timesConfig = {
      counts: s.tempTimesCounts,
      baseTimesSeconds: sortedTimes,
      realDay: true,
      postedToday: postedStatus,
      postedMessageRecords: [],
      lastCompletionSeconds: null,
      waitingForNextDay: false
    };
    saveJson(PATHS.times, timesConfig);
    resetUserAwaiting(s);
    return ctx.reply('✅ Real-day automation started. Bot will post daily at the configured times until you set times again.');
  }

  // Google: URL input
  if (s.awaitingGoogleUrl) {
    const url = msg;
    try { new URL(url); } catch (e) {
      resetUserAwaiting(s);
      return ctx.reply('❌ Invalid URL. Flow cancelled. Send "Set google" to start again.');
    }
    s.tempGoogleUrl = url;
    s.awaitingGoogleUrl = false;
    s.awaitingGoogleDesc = true;
    return ctx.reply('Send description text for the Google message (this will appear above the button).');
  }

  // Google: description input
  if (s.awaitingGoogleDesc) {
    const description = msg;
    s.awaitingGoogleDesc = false;
    s.awaitingGoogleTime = true;
    s.tempGoogleDesc = description;
    return ctx.reply('Send time for the Google message (HH:MM:SS). Example: 08:00:09');
  }

  // Google: time input
  if (s.awaitingGoogleTime) {
    const tsec = parseTimeToSeconds(msg);
    if (tsec === null) {
      resetUserAwaiting(s);
      return ctx.reply('❌ Invalid time format. Flow cancelled. Send "Set google" to start again.');
    }
    const gObj = { url: s.tempGoogleUrl, description: s.tempGoogleDesc || 'Go there', timeSeconds: tsec, lastButtonMessageId: null, postedToday: false };
    saveJson(PATHS.google, gObj);
    delete s.tempGoogleUrl; delete s.tempGoogleDesc;
    resetUserAwaiting(s);
    return ctx.reply('✅ Google button, description, and time updated.');
  }

  // Custom link: count
  if (s.awaitingCustomCount) {
    const n = parseInt(msg);
    if (Number.isNaN(n) || n <= 0) {
      resetUserAwaiting(s);
      return ctx.reply('❌ Invalid number. Flow cancelled. Send "Custom link" to start again.');
    }
    s.expectedCount = n;
    s.awaitingCustomCount = false;
    s.awaitingCustomLinks = true;
    return ctx.reply(`Send ${n * 2} lines: Description then Link, repeated ${n} times.`);
  }

  // Custom link: pairs (write m, mc, t) and send one-by-one to admin inbox, with correct rotation
  if (s.awaitingCustomLinks) {
    const lines = msg.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    if (lines.length !== s.expectedCount * 2) {
      return ctx.reply(`❌ Need ${s.expectedCount * 2} lines (description then link per item).`);
    }

    const existingMap = loadJson(PATHS.linkMap) || {};
    const linkMap = { ...existingMap };
    const results = [];

    // rotation pointer starts at first monetag
    let monetagPointer = 0;
    const monetagCount = monetagLinks.length || 0;

    for (let i = 0; i < lines.length; i += 2) {
      const description = lines[i];
      const targetLink = lines[i + 1];

      const monetag = monetagCount ? monetagLinks[monetagPointer] : null;
      monetagPointer = monetagCount ? (monetagPointer + 1) % monetagCount : 0;

      const combinedTarget = buildCombinedTarget(monetag, targetLink);

      let id; let attempts = 0; const MAX_ATTEMPTS = 1000;
      do {
        id = genId(5);
        attempts++;
        if (attempts >= MAX_ATTEMPTS) throw new Error('Unable to generate unique id, try again.');
      } while (linkMap[id]);

      const shortUrl = `${GITHUB_BASE}/${id}`;

      try {
        await axios.put(`${FIREBASE_URL}/${id}.json`, {
          m: monetag || null,
          mc: combinedTarget || targetLink,
          t: targetLink
        }, { timeout: 5000 });
      } catch (err) {
        resetUserAwaiting(s);
        return ctx.reply('❌ Failed to save mapping to Firebase. Flow cancelled.');
      }

      linkMap[id] = {
        monetag: monetag || null,
        target_original: targetLink,
        combined_target: combinedTarget,
        firebase_path: `${FIREBASE_URL}/${id}.json`,
        createdAt: Date.now()
      };

      results.push({ description, shortUrl, mapId: id });
    }

    // persist local map
    saveJson(PATHS.linkMap, linkMap);

    // send results one-by-one to admin inbox
    try {
      for (const r of results) {
        const text = `${r.description}\n\n${r.shortUrl}`;
        await bot.telegram.sendMessage(ctx.from.id, text, { disable_web_page_preview: true });
        await sleep(400);
      }
    } catch (e) {
      // fallback to single message
      let fallback = '✅ Custom links generated:\n\n';
      for (const r of results) fallback += `${r.description}\n${r.shortUrl}\n\n`;
      try { await bot.telegram.sendMessage(ctx.from.id, fallback); } catch (e2) { /* ignore */ }
    }

    resetUserAwaiting(s);
    return ctx.reply('✅ Custom links created and sent to your inbox (one-by-one).');
  }

  return next();
});

// --- 6. CORE SCHEDULER (runs every second) ---
async function checkAndPost() {
  if (isPosting) return;
  loadAll();

  const now = getNowSeconds();

  // --- Real-day start-time automation stop check ---
  if (timesConfig && timesConfig.realDay && Array.isArray(timesConfig.baseTimesSeconds) && timesConfig.baseTimesSeconds.length > 0) {
    const startTime = timesConfig.baseTimesSeconds[0];
    const meta = loadJson(PATHS.dayMeta);
    if (now >= startTime && now < startTime + 5) {
      if (!dayLinks.length && !(meta && meta.ready)) {
        const notifyText = '⚠️ Automation stopped: no new links submitted before the start time. Please Set times and submit new links.';
        console.log('[checkAndPost] Start-time missed. Notifying admin. lastUserId=', lastUserId);
        try {
          if (lastUserId) await bot.telegram.sendMessage(lastUserId, notifyText);
        } catch (e) { console.error('[checkAndPost] notify error:', e?.message || e); }
        deleteFile(PATHS.day);
        deleteFile(PATHS.dayMeta);
        deleteFile(PATHS.times);
        timesConfig = null;
        return;
      }
    }
  }

  // --- Google daily posting ---
  const g = loadJson(PATHS.google);
  if (g && typeof g.timeSeconds === 'number') {
    if (g.postedToday && now < g.timeSeconds) {
      g.postedToday = false;
      saveJson(PATHS.google, g);
    }
    if (!g.postedToday && now >= g.timeSeconds && now < g.timeSeconds + 5) {
      if (g.lastButtonMessageId) {
        try { await bot.telegram.deleteMessage(CHANNEL_ID, g.lastButtonMessageId); } catch (e) {}
      }
      try {
        const text = (g.description && g.description.trim().length > 0) ? g.description : 'Go there';
        const res = await bot.telegram.sendMessage(CHANNEL_ID, text, {
          reply_markup: { inline_keyboard: [[{ text: 'Open Google', url: g.url }]] }
        });
        if (res) { g.lastButtonMessageId = res.message_id; g.postedToday = true; saveJson(PATHS.google, g); }
      } catch (e) { /* ignore */ }
    }
  }

  // --- Times posting (real-day or virtual-day fallback) ---
  if (!timesConfig || !Array.isArray(timesConfig.baseTimesSeconds)) return;
  if (!dayLinks.length) return;

  if (timesConfig.realDay) {
    const first = timesConfig.baseTimesSeconds[0];
    const allPosted = timesConfig.postedToday.every(Boolean);
    if (allPosted && now < first) {
      timesConfig.postedToday = timesConfig.postedToday.map(() => false);
      timesConfig.postedMessageRecords = [];
      saveJson(PATHS.times, timesConfig);
    }
  }

  for (let i = 0; i < timesConfig.baseTimesSeconds.length; i++) {
    if (timesConfig.postedToday[i]) continue;
    const target = (timesConfig.baseTimesSeconds[i] + (timesConfig.currentOffsetSeconds || 0)) % 86400;
    if (now >= target) {
      isPosting = true;
      const isLastSlot = (i === timesConfig.baseTimesSeconds.length - 1);
      try {
        if (isLastSlot) {
          if (timesConfig.postedMessageRecords?.length > 0) {
            for (const rec of timesConfig.postedMessageRecords) {
              try { await bot.telegram.deleteMessage(CHANNEL_ID, rec.message_id); } catch(e) {}
            }
          }
          timesConfig.postedMessageRecords = [];
          for (let linkIdx = 0; linkIdx < dayLinks.length; linkIdx++) {
            await postLink(linkIdx);
          }
          timesConfig.postedToday[i] = true;
          timesConfig.lastCompletionSeconds = getNowSeconds();
          if (lastUserId) {
            try { await bot.telegram.sendMessage(lastUserId, '✅ Day is completed. Waiting for next day links...'); } catch(e) {}
          }
          deleteFile(PATHS.day);
          scheduleGoogleButton();
        } else {
          let startIdx = 0;
          for (let k = 0; k < i; k++) startIdx += timesConfig.counts[k];
          for (let j = 0; j < timesConfig.counts[i]; j++) await postLink(startIdx + j);
          timesConfig.postedToday[i] = true;
        }
        saveJson(PATHS.times, timesConfig);
      } catch (err) {
        // swallow errors
      } finally { isPosting = false; }
      break;
    }
  }
}

// --- postLink helper ---
async function postLink(index) {
  if (!dayLinks[index]) return;
  try {
    const message = `${dayLinks[index].description}\n\n${dayLinks[index].finalLink}`;
    const res = await bot.telegram.sendMessage(CHANNEL_ID, message, { disable_web_page_preview: true });
    if (res && res.message_id) {
      if (!timesConfig.postedMessageRecords) timesConfig.postedMessageRecords = [];
      timesConfig.postedMessageRecords.push({ message_id: res.message_id, linkIndex: index });
      saveJson(PATHS.times, timesConfig);
    }
  } catch(e) { /* ignore */ }
}

// --- scheduleGoogleButton ---
function scheduleGoogleButton() {
  setTimeout(async () => {
    const g = loadJson(PATHS.google);
    if (!g) return;
    if (g.lastButtonMessageId) try { await bot.telegram.deleteMessage(CHANNEL_ID, g.lastButtonMessageId); } catch(e) {}
    try {
      const text = (g.description && g.description.trim().length > 0) ? g.description : 'Go there';
      const res = await bot.telegram.sendMessage(CHANNEL_ID, text, {
        reply_markup: { inline_keyboard: [[{ text: 'Open Google', url: g.url }]] }
      });
      if (res) { g.lastButtonMessageId = res.message_id; saveJson(PATHS.google, g); }
    } catch(e) {}
  }, 30000);
}

// --- 7. STARTUP VALIDATION & LAUNCH ---
(async () => {
  try {
    const me = await bot.telegram.getMe();
    console.log('Bot validated as', me.username);
  } catch (err) {
    console.error('Token validation failed:', err.response?.description || err.message);
    process.exit(1);
  }

  setInterval(checkAndPost, 1000);
  bot.launch().then(() => console.log('Bot launched')).catch(e => {
    console.error('Failed to launch bot:', e.response?.description || e.message);
    process.exit(1);
  });

  process.once('SIGINT', () => bot.stop('SIGINT'));
  process.once('SIGTERM', () => bot.stop('SIGTERM'));
})();
