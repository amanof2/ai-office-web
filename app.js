/* AI 비서실 웹 대시보드 (GitHub Pages, 정적 파일)
 * - Google Identity Services 로그인 게이트: 세션 토큰은 sessionStorage 에만 저장
 * - 401 응답을 받으면 자동 로그아웃(로그인 화면으로 복귀)
 * - 프런트엔드에는 비밀값이 없다. config.js 의 공개값(GOOGLE_CLIENT_ID, RELAY_BASE_URL)만 사용한다.
 */
(function () {
  "use strict";

  var POLL_OFFICE_MS = 25000;
  var POLL_CHAT_MS = 28000;
  var HEALTH_REFRESH_MS = 60000;
  var FEED_LIMIT = 200;
  var VALID_TURNS = [4, 6, 8];
  var VALID_MEETING_MODES = ["turns", "1h", "1d", "unlimited"];
  var MEETING_MODE_LABELS = { turns: "턴", "1h": "1시간", "1d": "1일", unlimited: "무제한" };
  var MEETING_MODE_BY_LABEL = { "1시간": "1h", "1일": "1d", "무제한": "unlimited" };
  var VALID_TARGETS = ["web", "pickle", "cookie", "gemini", "groq", "openrouter"];
  // 기본 자동 회의 순환: 피클 ↔ 제미나이 (/health.meeting_speakers 가 오면 그 값을 우선)
  var DEFAULT_MEETING_SPEAKERS = ["pickle", "gemini"];
  var GIS_SCRIPT_URL = "https://accounts.google.com/gsi/client";

  var STORAGE = {
    token: "aiOffice.sessionToken",
    email: "aiOffice.sessionEmail",
    tab: "aiOffice.activeTab",
    officeTarget: "aiOffice.officeTarget",
    chatMode: "aiOffice.chatMode",
    chatTurns: "aiOffice.chatTurns",
    chatMeetingMode: "aiOffice.chatMeetingMode",
    chatTarget: "aiOffice.chatTarget",
    clearedAt: "aiOffice.chatClearedAt",
  };

  // 회의 머리말: [자동 회의 n/max] 주제: ...  또는  [자동 회의 N턴 · 1시간] / [자동 회의 N턴 · 1일] / [자동 회의 N턴 · 무제한]
  var MEETING_HEADER_RE = /^\s*\[자동 회의\s+(?:(\d+)\s*\/\s*(\d+)|(\d+)턴\s*·\s*(1시간|1일|무제한))\]\s*주제\s*:\s*([^\n]*)\r?\n?/;

  var SPEAKERS = {
    pickle: { key: "pickle", name: "피클AI", avatar: "피" },
    muse: { key: "muse", name: "메타 뮤즈", avatar: "뮤" },
    cookie: { key: "cookie", name: "쿠키(ChatGPT)", avatar: "쿠" },
    gemini: { key: "gemini", name: "제미나이(Gemini)", avatar: "제" },
    groq: { key: "groq", name: "Groq(초고속)", avatar: "G" },
    openrouter: { key: "openrouter", name: "OpenRouter(무료)", avatar: "O" },
  };

  var state = {
    activeTab: "office",
    officeTarget: "web",
    chatMode: "once",
    chatTurns: 4,
    chatMeetingMode: "turns",
    chatTarget: "web",
    clearedAt: null,
    officeItems: [],
    officeLastSync: null,
    feedItems: [],
    chatLastSync: null,
    health: null,
    healthAt: 0,
    meetingSpeakers: DEFAULT_MEETING_SPEAKERS.slice(),
    acking: {},
    manualDrafts: {},
    manualSubmitting: {},
    manualErrors: {},
    manualCopied: {},
    refreshing: { office: false, chat: false },
    sendingOffice: false,
    sendingChat: false,
    stoppingMeeting: false,
    forceScrollChat: false,
    timers: { office: null, chat: null },
    gisInitialized: false,
    googleReady: false,
    loggingOut: false,
  };

  // ---------------------------------------------------------------------------
  // 작은 도우미들
  // ---------------------------------------------------------------------------

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function safeGet(key) {
    try {
      return sessionStorage.getItem(key);
    } catch (err) {
      return null;
    }
  }

  function safeSet(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch (err) {
      /* 저장을 못 해도 동작에 지장 없게 */
    }
  }

  function safeRemove(key) {
    try {
      sessionStorage.removeItem(key);
    } catch (err) {
      /* 무시 */
    }
  }

  function getConfig() {
    var cfg = window.AI_OFFICE_CONFIG || {};
    var clientId = String(cfg.GOOGLE_CLIENT_ID || "").trim();
    var baseUrl = String(cfg.RELAY_BASE_URL || "").trim().replace(/\/+$/, "");
    var placeholder = !clientId || !baseUrl || /YOUR_|YOUR-|REPLACE|example\.com/i.test(clientId) ||
      /YOUR-|YOUR_|REPLACE|example\.com/i.test(baseUrl);
    return { googleClientId: clientId, relayBaseUrl: baseUrl, placeholder: !!placeholder };
  }

  function isLoggedIn() {
    return !!safeGet(STORAGE.token);
  }

  function parseMeetingMessage(message) {
    var text = String(message || "");
    var match = MEETING_HEADER_RE.exec(text);
    if (!match) {
      return { isMeeting: false, turn: null, max: null, mode: null, modeLabel: null, topic: null, body: text.trim() };
    }
    var isDuration = match[3] !== undefined;
    var modeLabel = isDuration ? String(match[4]) : null;
    return {
      isMeeting: true,
      turn: parseInt(isDuration ? match[3] : match[1], 10),
      max: isDuration ? null : parseInt(match[2], 10),
      mode: isDuration ? (MEETING_MODE_BY_LABEL[modeLabel] || "turns") : "turns",
      modeLabel: modeLabel,
      topic: String(match[5] || "").trim(),
      body: text.slice(match[0].length).trim(),
    };
  }

  function parseMeetingHeader(message) {
    return parseMeetingMessage(message);
  }

  function meetingModeOf(item, parsed) {
    var raw = item && item.meeting_mode ? String(item.meeting_mode) : "";
    if (VALID_MEETING_MODES.indexOf(raw) >= 0 && raw !== "turns") return raw;
    if (parsed && parsed.mode && parsed.mode !== "turns") return parsed.mode;
    return "turns";
  }

  function meetingModeLabel(mode) {
    return MEETING_MODE_LABELS[mode] || MEETING_MODE_LABELS.turns;
  }

  function isMeetingExpired(item) {
    if (!item || !item.meeting_ends_at) return false;
    var ends = Date.parse(item.meeting_ends_at);
    return !isNaN(ends) && ends <= Date.now();
  }

  function speakerFor(source) {
    if (source === "pickle") return SPEAKERS.pickle;
    if (source === "cookie") return SPEAKERS.cookie;
    if (source === "gemini") return SPEAKERS.gemini;
    if (source === "groq") return SPEAKERS.groq;
    if (source === "openrouter") return SPEAKERS.openrouter;
    return SPEAKERS.muse;
  }

  // /health.gemini_auto_enabled 가 true 면 서버가 제미나이 차례를 자동으로 답한다.
  function isGeminiAutoEnabled() {
    return !!(state.health && state.health.gemini_auto_enabled === true);
  }

  // /health.groq_auto_enabled · /health.openrouter_auto_enabled — 키가 있으면 서버가 자동 답변
  function isGroqAutoEnabled() {
    return !!(state.health && state.health.groq_auto_enabled === true);
  }

  function isOpenRouterAutoEnabled() {
    return !!(state.health && state.health.openrouter_auto_enabled === true);
  }

  function isSourceAutoEnabled(source) {
    if (source === "gemini") return isGeminiAutoEnabled();
    if (source === "groq") return isGroqAutoEnabled();
    if (source === "openrouter") return isOpenRouterAutoEnabled();
    return false;
  }

  // 수동 중계 AI (쿠키, 그리고 자동 응답이 꺼져 있을 때의 제미나이·Groq·OpenRouter):
  // API 키 직접 연동 대신 질문 복사 → 답변 붙여넣기 도우미를 쓴다.
  function isManualSource(source) {
    if (source === "cookie") return true;
    if (source === "gemini" || source === "groq" || source === "openrouter") {
      return !isSourceAutoEnabled(source);
    }
    return false;
  }

  function isPendingCookie(item) {
    return !!item && item.source === "cookie" && item.status === "pending" && !item.reply;
  }

  function isPendingGemini(item) {
    return !!item && item.source === "gemini" && item.status === "pending" && !item.reply;
  }

  function isPendingGeminiAuto(item) {
    return isPendingGemini(item) && isGeminiAutoEnabled();
  }

  function isPendingGroq(item) {
    return !!item && item.source === "groq" && item.status === "pending" && !item.reply;
  }

  function isPendingOpenRouter(item) {
    return !!item && item.source === "openrouter" && item.status === "pending" && !item.reply;
  }

  function isPendingGroqAuto(item) {
    return isPendingGroq(item) && isGroqAutoEnabled();
  }

  function isPendingOpenRouterAuto(item) {
    return isPendingOpenRouter(item) && isOpenRouterAutoEnabled();
  }

  // 자동 응답이 켜진 AI 차례가 대기 중인지 (제미나이·Groq·OpenRouter)
  function isPendingAuto(item) {
    return isPendingGeminiAuto(item) || isPendingGroqAuto(item) || isPendingOpenRouterAuto(item);
  }

  function isPendingManual(item) {
    return (
      isPendingCookie(item) ||
      (isPendingGemini(item) && !isGeminiAutoEnabled()) ||
      (isPendingGroq(item) && !isGroqAutoEnabled()) ||
      (isPendingOpenRouter(item) && !isOpenRouterAutoEnabled())
    );
  }

  function manualSpeakerFor(item) {
    var source = item ? item.source : "cookie";
    if (source === "gemini") return SPEAKERS.gemini;
    if (source === "groq") return SPEAKERS.groq;
    if (source === "openrouter") return SPEAKERS.openrouter;
    return SPEAKERS.cookie;
  }

  function buildCookieQuestion(item) {
    if (!item) return "";
    return String(item.message || "").trim();
  }

  function findFeedItem(itemId) {
    var lists = [state.feedItems, state.officeItems];
    for (var i = 0; i < lists.length; i++) {
      var list = lists[i] || [];
      for (var j = 0; j < list.length; j++) {
        if (list[j].id === itemId) return list[j];
      }
    }
    return null;
  }

  function selectorEscape(value) {
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function targetName(target) {
    if (target === "pickle") return SPEAKERS.pickle.name;
    if (target === "cookie") return SPEAKERS.cookie.name;
    if (target === "gemini") return SPEAKERS.gemini.name;
    if (target === "groq") return SPEAKERS.groq.name;
    if (target === "openrouter") return SPEAKERS.openrouter.name;
    return SPEAKERS.muse.name;
  }

  function formatTime(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    try {
      return d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
    } catch (err) {
      return "";
    }
  }

  function formatClock(date) {
    if (!date) return "";
    try {
      return date.toLocaleTimeString("ko-KR", { hour12: false });
    } catch (err) {
      return "";
    }
  }

  // ---------------------------------------------------------------------------
  // API 호출 (세션 토큰은 Authorization: Bearer, 401 이면 자동 로그아웃)
  // ---------------------------------------------------------------------------

  function ApiError(message, status, data, retryAfter) {
    this.name = "ApiError";
    this.message = message;
    this.status = status;
    this.data = data;
    this.retryAfter = retryAfter;
  }
  ApiError.prototype = Object.create(Error.prototype);

  async function apiRequest(path, options) {
    var opts = options || {};
    var cfg = getConfig();
    var headers = {};
    var token = safeGet(STORAGE.token);
    if (token) headers["Authorization"] = "Bearer " + token;
    var fetchOptions = { method: opts.method || "GET", headers: headers };
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
      fetchOptions.body = JSON.stringify(opts.body);
    }
    var res;
    try {
      res = await fetch(cfg.relayBaseUrl + path, fetchOptions);
    } catch (err) {
      throw new ApiError("network_error", null, null, null);
    }
    var data = null;
    try {
      data = await res.json();
    } catch (err) {
      data = null;
    }
    if (res.status === 401) {
      handleUnauthorized();
      throw new ApiError("unauthorized", 401, data, null);
    }
    if (!res.ok) {
      var detail = data && data.detail ? String(data.detail) : "HTTP " + res.status;
      throw new ApiError(detail, res.status, data, res.headers.get("Retry-After"));
    }
    return data || {};
  }

  function handleApiError(err, where) {
    if (err && err.status === 401) return; // showSignin 은 handleUnauthorized 가 처리
    var msg = "요청에 실패했어요.";
    if (err) {
      if (err.status === 429) {
        msg = "요청이 너무 잦아요. " + (err.retryAfter ? err.retryAfter + "초 뒤에 " : "잠시 후 ") + "다시 시도해 주세요.";
      } else if (err.status === 403) {
        msg = "이 요청은 허용되지 않았어요.";
      } else if (err.status === 404) {
        msg = "항목을 찾을 수 없어요.";
      } else if (err.status === 422) {
        msg = "입력 값을 확인해 주세요.";
      } else if (err.status === null || err.status === undefined) {
        msg = "릴레이 서버에 연결하지 못했어요. 네트워크나 Render 주소를 확인해 주세요.";
      } else if (err.status >= 500) {
        msg = "릴레이 서버가 응답하지 않아요. 잠시 후 다시 시도해 주세요. (무료 서버는 잠들었다 깨어나는 데 시간이 걸려요)";
      }
    }
    showToast(msg, true);
    return msg;
  }

  // ---------------------------------------------------------------------------
  // 토스트
  // ---------------------------------------------------------------------------

  var toastTimer = null;

  function showToast(text, isError) {
    var toast = $("toast");
    if (!toast) return;
    toast.textContent = text;
    toast.classList.toggle("is-error", !!isError);
    toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.hidden = true;
    }, 4200);
  }

  // ---------------------------------------------------------------------------
  // 수동 중계 AI(쿠키·제미나이) 응답 도우미 — pending 턴의 질문 복사 · 답변 전송
  // ---------------------------------------------------------------------------

  var manualCopiedTimers = {};

  function manualHelperSelector(itemId) {
    return '.cookie-helper[data-item-id="' + selectorEscape(itemId) + '"]';
  }

  function manualHelperConfig(item) {
    if (item && item.source === "gemini") {
      return {
        boxClass: "cookie-helper helper-gemini",
        rowClass: "cookie-helper-row helper-gemini",
        title: "제미나이(Gemini) 응답 도우미",
        hint: "질문을 복사해 Gemini에 붙여 넣고, 받은 답변을 아래에 붙여 넣어 주세요.",
        placeholder: "Gemini 답변을 여기에 붙여 넣으세요",
        ariaLabel: "제미나이(Gemini) 답변 입력",
        sendLabel: "제미나이 답변 전송",
        copiedToast: "질문을 복사했어요. Gemini에 붙여 넣어 보세요.",
        sentToast: "제미나이 답변을 전송했어요.",
        failedDefault: "제미나이 답변을 전송하지 못했어요.",
      };
    }
    if (item && item.source === "groq") {
      return {
        boxClass: "cookie-helper helper-groq",
        rowClass: "cookie-helper-row helper-groq",
        title: "Groq(초고속) 응답 도우미",
        hint: "질문을 복사해 Groq 콘솔(console.groq.com)에 붙여 넣고, 받은 답변을 아래에 붙여 넣어 주세요.",
        placeholder: "Groq 답변을 여기에 붙여 넣으세요",
        ariaLabel: "Groq(초고속) 답변 입력",
        sendLabel: "Groq 답변 전송",
        copiedToast: "질문을 복사했어요. Groq에 붙여 넣어 보세요.",
        sentToast: "Groq 답변을 전송했어요.",
        failedDefault: "Groq 답변을 전송하지 못했어요.",
      };
    }
    if (item && item.source === "openrouter") {
      return {
        boxClass: "cookie-helper helper-openrouter",
        rowClass: "cookie-helper-row helper-openrouter",
        title: "OpenRouter(무료) 응답 도우미",
        hint: "질문을 복사해 OpenRouter 채팅(openrouter.ai/chat)에 붙여 넣고, 받은 답변을 아래에 붙여 넣어 주세요.",
        placeholder: "OpenRouter 답변을 여기에 붙여 넣으세요",
        ariaLabel: "OpenRouter(무료) 답변 입력",
        sendLabel: "OpenRouter 답변 전송",
        copiedToast: "질문을 복사했어요. OpenRouter에 붙여 넣어 보세요.",
        sentToast: "OpenRouter 답변을 전송했어요.",
        failedDefault: "OpenRouter 답변을 전송하지 못했어요.",
      };
    }
    return {
      boxClass: "cookie-helper helper-cookie",
      rowClass: "cookie-helper-row helper-cookie",
      title: "쿠키(ChatGPT) 응답 도우미",
      hint: "질문을 복사해 ChatGPT에 붙여 넣고, 받은 답변을 아래에 붙여 넣어 주세요.",
      placeholder: "ChatGPT 답변을 여기에 붙여 넣으세요",
      ariaLabel: "쿠키(ChatGPT) 답변 입력",
      sendLabel: "쿠키 답변 전송",
      copiedToast: "질문을 복사했어요. ChatGPT에 붙여 넣어 보세요.",
      sentToast: "쿠키 답변을 전송했어요.",
      failedDefault: "쿠키 답변을 전송하지 못했어요.",
    };
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (err) {
        /* 아래 대체 경로 시도 */
      }
    }
    var previousFocus = document.activeElement;
    try {
      var area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.top = "-1000px";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.focus();
      area.select();
      area.setSelectionRange(0, area.value.length);
      var ok = document.execCommand("copy");
      document.body.removeChild(area);
      if (previousFocus && previousFocus.focus) {
        try {
          previousFocus.focus();
        } catch (err) {
          /* 무시 */
        }
      }
      return !!ok;
    } catch (err) {
      return false;
    }
  }

  function updateManualCopyButtons(itemId, copied) {
    var buttons = document.querySelectorAll(manualHelperSelector(itemId) + " .cookie-copy-btn");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].textContent = copied ? "복사됨!" : "질문 복사";
      buttons[i].classList.toggle("is-copied", !!copied);
    }
  }

  // ---------------------------------------------------------------------------
  // 전체 텍스트 복사 — 회의 전체 · 전체 대화 · 피클 최종 내용정리
  // navigator.clipboard.writeText() 우선, 실패 시 textarea + execCommand('copy') 대체 경로
  // ---------------------------------------------------------------------------

  var copyFeedbackState = {};
  var copyFeedbackTimers = {};
  var COPY_DIVIDER = "────────────────────────────";
  var COPY_DIVIDER_STRONG = "════════════════════════════";

  function formatFullTime(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    function pad(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function copyButtonLabel(key, defaultLabel) {
    return copyFeedbackState[key] ? "복사됨!" : defaultLabel;
  }

  function setCopyFeedback(key, copied) {
    if (copied) copyFeedbackState[key] = true;
    else delete copyFeedbackState[key];
    var nodes = document.querySelectorAll('[data-copy-key="' + selectorEscape(key) + '"]');
    for (var i = 0; i < nodes.length; i++) {
      var label = nodes[i].getAttribute("data-copy-label") || "";
      nodes[i].textContent = copied ? "복사됨!" : label;
      nodes[i].classList.toggle("is-copied", !!copied);
    }
  }

  async function copyWithFeedback(key, text, successToast) {
    if (!text) {
      showToast("복사할 내용이 없어요.", true);
      return false;
    }
    var ok = await copyTextToClipboard(text);
    if (!ok) {
      showToast("복사하지 못했어요. 내용을 길게 눌러 직접 선택해 복사해 주세요.", true);
      return false;
    }
    setCopyFeedback(key, true);
    showToast(successToast || "복사했어요.");
    if (copyFeedbackTimers[key]) clearTimeout(copyFeedbackTimers[key]);
    copyFeedbackTimers[key] = setTimeout(function () {
      delete copyFeedbackTimers[key];
      setCopyFeedback(key, false);
    }, 1800);
    return true;
  }

  function orderedFeedForCopy() {
    return getVisibleFeed().slice().sort(function (a, b) {
      var ca = String(a.created_at || "");
      var cb = String(b.created_at || "");
      if (ca !== cb) return ca < cb ? -1 : 1;
      var ia = String(a.id || "");
      var ib = String(b.id || "");
      return ia < ib ? -1 : (ia > ib ? 1 : 0);
    });
  }

  function collectMeetingItems(meetingId) {
    var turns = [];
    var summary = null;
    var list = state.feedItems || [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (it.is_summary) {
        if (it.summary_of_meeting_id === meetingId) summary = it;
        continue;
      }
      if (it.meeting_id === meetingId) turns.push(it);
    }
    turns.sort(function (a, b) {
      var ta = parseInt(a.turn_index, 10) || 0;
      var tb = parseInt(b.turn_index, 10) || 0;
      if (ta !== tb) return ta - tb;
      return String(a.created_at || "").localeCompare(String(b.created_at || ""));
    });
    return { turns: turns, summary: summary };
  }

  function meetingMeta(meetingId, turns, summary) {
    var first = turns.length ? turns[0] : null;
    var parsed = first
      ? parseMeetingMessage(first.message)
      : { isMeeting: false, topic: "", body: "", mode: "turns", max: null, turn: null };
    var mode = first ? meetingModeOf(first, parsed) : "turns";
    if ((!first || parsed.mode === "turns") && summary && summary.meeting_mode) {
      var smode = String(summary.meeting_mode);
      if (VALID_MEETING_MODES.indexOf(smode) >= 0) mode = smode;
    }
    var topic = String(
      (first && first.topic) || parsed.topic || (summary && summary.topic) || "회의"
    );
    var maxTurns = first
      ? (parseInt(first.max_turns, 10) || parsed.max || null)
      : ((summary && parseInt(summary.max_turns, 10)) || null);
    var modeText = mode === "turns"
      ? (maxTurns ? maxTurns + "턴 회의" : "턴 회의")
      : meetingModeLabel(mode) + " 회의";
    var startedAt = (first && (first.meeting_started_at || first.created_at)) ||
      (summary && summary.meeting_started_at) || null;
    var endedAt = (summary && summary.created_at) || null;
    var stopReason = null;
    var pendingTurn = false;
    for (var i = 0; i < turns.length; i++) {
      var t = turns[i];
      if (t.status === "pending") pendingTurn = true;
      if (!stopReason) {
        if (t.meeting_stop_reason) stopReason = String(t.meeting_stop_reason);
        else if (t.status === "stopped" || t.meeting_stopped) stopReason = "stopped";
      }
      if (!endedAt && t.replied_at) endedAt = t.replied_at;
    }
    if (!endedAt && turns.length) {
      var lt = turns[turns.length - 1];
      endedAt = lt.replied_at || lt.created_at || null;
    }
    var endReason = summary && summary.meeting_end_reason ? String(summary.meeting_end_reason) : "";
    var statusText;
    if (pendingTurn) {
      statusText = "진행 중";
    } else if (endReason === "expired" || stopReason === "expired") {
      statusText = "시간 만료";
    } else if (endReason === "stopped" || stopReason) {
      statusText = "중단됨";
    } else if (endReason === "completed") {
      statusText = "완료";
    } else if (mode === "turns" && turns.length) {
      var lastTurn = turns[turns.length - 1];
      var lastNo = parseInt(lastTurn.turn_index, 10) || 0;
      var left = parseInt(lastTurn.turns_left, 10);
      statusText = (left === 0 || (maxTurns && lastNo >= maxTurns)) ? "완료" : "진행 중";
    } else {
      statusText = "진행 중";
    }
    if (!pendingTurn && summary) {
      statusText += (summary.status === "done" && summary.reply)
        ? " · 최종 내용정리 포함"
        : " · 최종 내용정리 중";
    }
    return {
      mode: mode,
      modeText: modeText,
      topic: topic,
      maxTurns: maxTurns,
      startedAt: startedAt,
      endedAt: endedAt,
      statusText: statusText,
    };
  }

  function buildMeetingCopyText(meetingId) {
    var data = collectMeetingItems(meetingId);
    if (!data.turns.length && !data.summary) return "";
    var meta = meetingMeta(meetingId, data.turns, data.summary);
    var lines = [];
    lines.push(COPY_DIVIDER_STRONG);
    lines.push("AI 비서실 자동 회의 · " + meta.modeText);
    lines.push("주제: " + meta.topic);
    var when = "";
    if (meta.startedAt) {
      when = formatFullTime(meta.startedAt);
      if (meta.endedAt) when += " ~ " + formatFullTime(meta.endedAt);
    }
    lines.push("상태: " + meta.statusText + (when ? " · " + when : ""));
    lines.push(COPY_DIVIDER_STRONG);
    lines.push("");
    for (var i = 0; i < data.turns.length; i++) {
      var t = data.turns[i];
      var parsed = parseMeetingMessage(t.message);
      var speaker = speakerFor(t.source);
      var turnNo = parseInt(t.turn_index, 10) || parsed.turn || (i + 1);
      var stamp = formatFullTime(t.created_at);
      lines.push("[" + turnNo + "턴 · " + speaker.name + (stamp ? " · " + stamp : "") + "]");
      if (turnNo === 1 && parsed.body) lines.push("지시: " + parsed.body);
      if (t.reply) {
        lines.push("답변: " + String(t.reply).trim());
      } else if (t.status === "stopped" || t.meeting_stopped) {
        lines.push("(중단됨 · 답변 없음)");
      } else {
        lines.push("(답변 대기 중)");
      }
      lines.push("");
    }
    if (data.summary) {
      lines.push(COPY_DIVIDER);
      if (data.summary.status === "done" && data.summary.reply) {
        lines.push("■ 피클 최종 내용정리");
        lines.push(String(data.summary.reply).trim());
      } else {
        lines.push("■ 피클 최종 내용정리 (정리 중…)");
      }
      lines.push(COPY_DIVIDER);
    }
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
  }

  function buildSummaryCopyText(summary, meetingId) {
    if (!summary || !summary.reply) return "";
    var mid = meetingId || summary.summary_of_meeting_id || "";
    var topic = String(summary.topic || "");
    if (!topic && mid) {
      var data = collectMeetingItems(mid);
      if (data.turns.length) {
        topic = meetingMeta(mid, data.turns, summary).topic;
      }
    }
    var head = "■ 피클 최종 내용정리" + (topic ? " · " + topic : "");
    return head + "\n" + COPY_DIVIDER + "\n" + String(summary.reply).trim() + "\n";
  }

  function buildFullCopyText() {
    var visible = orderedFeedForCopy();
    if (!visible.length) return "";
    var summaries = {};
    var lastMeetingIndex = {};
    for (var i = 0; i < visible.length; i++) {
      var it = visible[i];
      if (it.is_summary) {
        if (it.summary_of_meeting_id) summaries[it.summary_of_meeting_id] = it;
        continue;
      }
      if (it.meeting_id) lastMeetingIndex[it.meeting_id] = i;
    }
    var lines = [];
    lines.push(COPY_DIVIDER_STRONG);
    lines.push("AI 비서실 전체 대화 · " + formatFullTime(new Date().toISOString()));
    lines.push(COPY_DIVIDER_STRONG);
    var meetingHeaderAdded = {};
    for (var j = 0; j < visible.length; j++) {
      var item = visible[j];
      if (item.is_summary) {
        var smid = item.summary_of_meeting_id || "";
        if (!lastMeetingIndex.hasOwnProperty(smid)) {
          lines.push("");
          lines.push("■ 피클 최종 내용정리" + (item.topic ? " · " + item.topic : ""));
          lines.push(item.status === "done" && item.reply ? String(item.reply).trim() : "(정리 중…)");
          lines.push(COPY_DIVIDER);
        }
        continue;
      }
      if (item.meeting_id) {
        if (!meetingHeaderAdded[item.meeting_id]) {
          meetingHeaderAdded[item.meeting_id] = true;
          var data = collectMeetingItems(item.meeting_id);
          var meta = meetingMeta(item.meeting_id, data.turns, data.summary);
          lines.push("");
          lines.push(COPY_DIVIDER);
          lines.push("■ 자동 회의 · " + meta.modeText + " · 주제: " + meta.topic);
          lines.push(COPY_DIVIDER);
        }
        var parsed = parseMeetingMessage(item.message);
        var speaker = speakerFor(item.source);
        var turnNo = parseInt(item.turn_index, 10) || parsed.turn || 1;
        var stamp = formatFullTime(item.replied_at || item.created_at);
        lines.push("[" + turnNo + "턴 · " + speaker.name + (stamp ? " · " + stamp : "") + "]");
        if (turnNo === 1 && parsed.body) lines.push("나: " + parsed.body);
        if (item.reply) {
          lines.push(speaker.name + ": " + String(item.reply).trim());
        } else if (item.status === "stopped" || item.meeting_stopped) {
          lines.push("(" + speaker.name + " 답변 취소 · " +
            (item.meeting_stop_reason === "expired" ? "시간 만료" : "회의 중단") + ")");
        } else {
          lines.push("(" + speaker.name + " 답변 대기 중)");
        }
        lines.push("");
        if (lastMeetingIndex[item.meeting_id] === j) {
          var summ = summaries[item.meeting_id];
          if (summ) {
            lines.push(COPY_DIVIDER);
            lines.push("■ 피클 최종 내용정리");
            lines.push(summ.status === "done" && summ.reply ? String(summ.reply).trim() : "(정리 중…)");
            lines.push(COPY_DIVIDER);
          }
          lines.push("■ 자동 회의 끝");
        }
      } else {
        var oneSpeaker = speakerFor(item.source);
        var qstamp = formatFullTime(item.created_at);
        lines.push("");
        lines.push("[질문" + (qstamp ? " · " + qstamp : "") + "] 나: " + String(item.message || "").trim());
        if (item.reply) {
          lines.push("[" + oneSpeaker.name + " · " + formatFullTime(item.replied_at || item.created_at) + "] " + String(item.reply).trim());
        } else if (item.status === "stopped") {
          lines.push("(" + oneSpeaker.name + " 답변 취소)");
        } else {
          lines.push("(" + oneSpeaker.name + " 답변 대기 중)");
        }
        lines.push(COPY_DIVIDER);
      }
    }
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
  }

  function copySummaryText(summaryId, meetingId) {
    var summary = findFeedItem(summaryId);
    if (!summary || !summary.reply) {
      showToast("정리 내용이 아직 없어요.", true);
      return;
    }
    copyWithFeedback(
      "summary:" + summaryId,
      buildSummaryCopyText(summary, meetingId),
      "피클 최종 내용정리를 복사했어요."
    );
  }

  function copyMeetingTranscript(meetingId) {
    copyWithFeedback("meeting:" + meetingId, buildMeetingCopyText(meetingId), "회의 전체 내용을 복사했어요.");
  }

  function copyAllConversation() {
    copyWithFeedback("all", buildFullCopyText(), "전체 대화를 복사했어요.");
  }

  async function copyManualQuestion(itemId) {
    var item = findFeedItem(itemId);
    var cfg = manualHelperConfig(item);
    var text = buildCookieQuestion(item);
    if (!text) {
      showToast("복사할 질문 내용이 없어요.", true);
      return;
    }
    var ok = await copyTextToClipboard(text);
    if (!ok) {
      showToast("질문을 복사하지 못했어요. 질문 내용을 직접 선택해 복사해 주세요.", true);
      return;
    }
    state.manualCopied[itemId] = true;
    updateManualCopyButtons(itemId, true);
    showToast(cfg.copiedToast);
    if (manualCopiedTimers[itemId]) clearTimeout(manualCopiedTimers[itemId]);
    manualCopiedTimers[itemId] = setTimeout(function () {
      delete state.manualCopied[itemId];
      delete manualCopiedTimers[itemId];
      updateManualCopyButtons(itemId, false);
    }, 2200);
  }

  function setManualSubmittingUI(itemId, submitting) {
    var cfg = manualHelperConfig(findFeedItem(itemId));
    var boxes = document.querySelectorAll(manualHelperSelector(itemId));
    for (var i = 0; i < boxes.length; i++) {
      var sendBtn = boxes[i].querySelector(".btn-cookie-send");
      var input = boxes[i].querySelector(".cookie-reply-input");
      if (sendBtn) {
        sendBtn.disabled = !!submitting;
        sendBtn.textContent = submitting ? "전송 중…" : cfg.sendLabel;
      }
      if (input) input.disabled = !!submitting;
    }
  }

  function renderActiveTab() {
    if (state.activeTab === "office") {
      renderOffice();
    } else {
      renderChat();
      updateChatStatus();
    }
  }

  function waitForRefresh(which) {
    return new Promise(function (resolve) {
      var tries = 0;
      (function check() {
        if (!state.refreshing[which] || tries >= 50) {
          resolve();
          return;
        }
        tries += 1;
        setTimeout(check, 100);
      })();
    });
  }

  function markItemReplied(itemId, replyText) {
    var now = new Date().toISOString();
    [state.feedItems, state.officeItems].forEach(function (list) {
      (list || []).forEach(function (it) {
        if (it.id === itemId) {
          it.status = "done";
          it.reply = replyText;
          it.replied_at = it.replied_at || now;
        }
      });
    });
  }

  async function submitManualReply(itemId) {
    if (!itemId || state.manualSubmitting[itemId]) return;
    var cfg = manualHelperConfig(findFeedItem(itemId));
    var text = String(state.manualDrafts[itemId] || "").trim();
    if (!text) {
      state.manualErrors[itemId] = "답변을 입력해 주세요.";
      renderActiveTab();
      return;
    }
    state.manualSubmitting[itemId] = true;
    delete state.manualErrors[itemId];
    setManualSubmittingUI(itemId, true);
    try {
      await apiRequest("/api/muse-chat/reply", {
        method: "POST",
        body: { id: itemId, reply: text },
      });
      delete state.manualDrafts[itemId];
      markItemReplied(itemId, text);
      showToast(cfg.sentToast);
      renderActiveTab();
      // 폴링 중이었다면 끝난 뒤에 새 피드를 다시 불러 온다
      await waitForRefresh(state.activeTab === "office" ? "office" : "chat");
      if (state.activeTab === "office") {
        await refreshOffice(true);
      } else {
        await refreshChat(true);
      }
    } catch (err) {
      delete state.manualSubmitting[itemId];
      if (err && err.status === 401) return; // handleUnauthorized 가 로그인 화면으로 전환
      var msg = handleApiError(err, "manual");
      state.manualErrors[itemId] = msg || cfg.failedDefault;
      renderActiveTab();
    } finally {
      delete state.manualSubmitting[itemId];
      setManualSubmittingUI(itemId, false);
    }
  }

  function captureManualFocus() {
    var active = document.activeElement;
    if (!active || !active.classList || !active.classList.contains("cookie-reply-input")) return null;
    return {
      id: active.getAttribute("data-item-id"),
      start: active.selectionStart,
      end: active.selectionEnd,
    };
  }

  function restoreManualFocus(info) {
    if (!info || !info.id) return;
    var nodes = document.querySelectorAll(
      '.cookie-reply-input[data-item-id="' + selectorEscape(info.id) + '"]'
    );
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node.offsetParent === null) continue; // 숨겨진 탭은 건너뜀
      try {
        node.focus({ preventScroll: true });
        if (typeof info.start === "number") node.setSelectionRange(info.start, info.end);
      } catch (err) {
        /* 무시 */
      }
      return;
    }
  }

  function buildManualHelper(item) {
    var id = item.id;
    var cfg = manualHelperConfig(item);
    var copied = !!state.manualCopied[id];
    var submitting = !!state.manualSubmitting[id];
    var box = el("div", cfg.boxClass);
    box.setAttribute("data-item-id", id);

    var head = el("div", "cookie-helper-head");
    head.appendChild(el("span", "cookie-helper-title", cfg.title));
    var copyBtn = el("button", "cookie-copy-btn" + (copied ? " is-copied" : ""), copied ? "복사됨!" : "질문 복사");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", function () {
      copyManualQuestion(id);
    });
    head.appendChild(copyBtn);
    box.appendChild(head);

    box.appendChild(el("p", "cookie-helper-hint", cfg.hint));

    var details = el("details", "cookie-question");
    details.appendChild(el("summary", "cookie-question-summary", "질문 내용 보기"));
    details.appendChild(el("pre", "cookie-question-text", buildCookieQuestion(item)));
    box.appendChild(details);

    var ta = el("textarea", "cookie-reply-input");
    ta.rows = 3;
    ta.maxLength = 8000;
    ta.placeholder = cfg.placeholder;
    ta.setAttribute("data-item-id", id);
    ta.setAttribute("aria-label", cfg.ariaLabel);
    ta.value = state.manualDrafts[id] || "";
    ta.disabled = submitting;
    ta.addEventListener("input", function () {
      state.manualDrafts[id] = ta.value;
      if (state.manualErrors[id]) {
        delete state.manualErrors[id];
        var errBox = box.querySelector(".cookie-error");
        if (errBox) {
          errBox.textContent = "";
          errBox.hidden = true;
        }
      }
    });
    ta.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        submitManualReply(id);
      }
    });
    box.appendChild(ta);

    var errorText = state.manualErrors[id] || "";
    var errorEl = el("p", "cookie-error", errorText);
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = !errorText;
    box.appendChild(errorEl);

    var foot = el("div", "cookie-helper-foot");
    var sendBtn = el("button", "btn-cookie-send", submitting ? "전송 중…" : cfg.sendLabel);
    sendBtn.type = "button";
    sendBtn.disabled = submitting;
    sendBtn.addEventListener("click", function () {
      submitManualReply(id);
    });
    foot.appendChild(sendBtn);
    box.appendChild(foot);
    return box;
  }

  function buildManualHelperRow(item) {
    var cfg = manualHelperConfig(item);
    var row = el("div", cfg.rowClass);
    row.appendChild(buildManualHelper(item));
    return row;
  }

  // ---------------------------------------------------------------------------
  // 로그인 게이트 (Google Identity Services)
  // ---------------------------------------------------------------------------

  function showSigninMessage(text) {
    var box = $("signin-message");
    if (!box) return;
    if (!text) {
      box.textContent = "";
      box.hidden = true;
      return;
    }
    box.textContent = text;
    box.hidden = false;
  }

  function showSignin(message) {
    stopPolling();
    state.loggingOut = false;
    $("app-screen").hidden = true;
    $("signin-screen").hidden = false;
    showSigninMessage(message || "");
    var cfg = getConfig();
    if (cfg.placeholder) {
      $("google-signin-button").textContent = "";
      $("google-signin-button").appendChild(el("span", "hint", "config.js 설정 필요"));
      showSigninMessage("설정이 필요해요: config.js 의 GOOGLE_CLIENT_ID 와 RELAY_BASE_URL 을 실제 값으로 바꾼 뒤 다시 열어 주세요.");
    } else if (!state.gisInitialized) {
      initGoogleSignin();
    }
  }

  function handleUnauthorized() {
    if (state.loggingOut) return;
    state.loggingOut = true;
    safeRemove(STORAGE.token);
    safeRemove(STORAGE.email);
    try {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        window.google.accounts.id.disableAutoSelect();
      }
    } catch (err) {
      /* 무시 */
    }
    showSignin("세션이 만료됐어요. 다시 로그인해 주세요.");
  }

  function loadGisScript(callback) {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      callback();
      return;
    }
    var existing = document.querySelector('script[data-gis="1"]');
    if (existing) {
      existing.addEventListener("load", callback);
      return;
    }
    var script = document.createElement("script");
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.setAttribute("data-gis", "1");
    script.addEventListener("load", callback);
    script.addEventListener("error", function () {
      showSigninMessage("Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인한 뒤 새로고침해 주세요.");
    });
    document.head.appendChild(script);
  }

  function initGoogleSignin() {
    var cfg = getConfig();
    if (cfg.placeholder) return;
    loadGisScript(function () {
      var g = window.google && window.google.accounts && window.google.accounts.id;
      if (!g) return;
      try {
        g.initialize({
          client_id: cfg.googleClientId,
          callback: onGoogleCredential,
          auto_select: false,
          cancel_on_tap_outside: true,
        });
        var button = $("google-signin-button");
        button.textContent = "";
        g.renderButton(button, {
          theme: "outline",
          size: "large",
          shape: "pill",
          text: "signin_with",
          locale: "ko",
          width: 280,
        });
        state.gisInitialized = true;
        state.googleReady = true;
        setTimeout(function () {
          if (!button.childElementCount) {
            showSigninMessage("Google 로그인 버튼을 표시하지 못했어요. Google Cloud 의 승인된 JavaScript 원본에 이 사이트 주소가 들어 있는지 확인해 주세요.");
          }
        }, 1800);
      } catch (err) {
        showSigninMessage("Google 로그인을 초기화하지 못했어요. config.js 의 GOOGLE_CLIENT_ID 를 확인해 주세요.");
      }
    });
  }

  async function onGoogleCredential(response) {
    if (!response || !response.credential) {
      showSigninMessage("Google 로그인 응답을 받지 못했어요. 다시 시도해 주세요.");
      return;
    }
    var cfg = getConfig();
    showSigninMessage("");
    var res;
    try {
      res = await fetch(cfg.relayBaseUrl + "/api/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credential: response.credential }),
      });
    } catch (err) {
      showSigninMessage("릴레이 서버에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.");
      return;
    }
    var data = null;
    try {
      data = await res.json();
    } catch (err) {
      data = null;
    }
    if (!res.ok) {
      if (res.status === 403) {
        showSigninMessage("이 Google 계정은 허용 목록(ALLOWED_EMAILS)에 없어요.");
      } else if (res.status === 503 || res.status >= 500) {
        showSigninMessage("릴레이 서버가 잠들었다 깨어나는 중일 수 있어요. 잠시 후 다시 시도해 주세요.");
      } else {
        showSigninMessage("Google 로그인을 확인하지 못했어요. 다시 시도해 주세요.");
      }
      return;
    }
    if (!data || !data.session_token) {
      showSigninMessage("세션 토큰을 받지 못했어요. 다시 시도해 주세요.");
      return;
    }
    safeSet(STORAGE.token, data.session_token);
    safeSet(STORAGE.email, data.email || "");
    enterApp();
  }

  function logout() {
    state.loggingOut = true;
    safeRemove(STORAGE.token);
    safeRemove(STORAGE.email);
    try {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        window.google.accounts.id.disableAutoSelect();
      }
    } catch (err) {
      /* 무시 */
    }
    showSignin("로그아웃됐어요.");
  }

  // ---------------------------------------------------------------------------
  // 화면 전환 & 환경 설정 복원
  // ---------------------------------------------------------------------------

  function restorePrefs() {
    var t = safeGet(STORAGE.officeTarget);
    if (VALID_TARGETS.indexOf(t) >= 0) state.officeTarget = t;
    var m = safeGet(STORAGE.chatMode);
    if (m === "once" || m === "meeting") state.chatMode = m;
    var turns = parseInt(safeGet(STORAGE.chatTurns), 10);
    state.chatTurns = VALID_TURNS.indexOf(turns) >= 0 ? turns : 4;
    var mm = safeGet(STORAGE.chatMeetingMode);
    state.chatMeetingMode = VALID_MEETING_MODES.indexOf(mm) >= 0 ? mm : "turns";
    var ct = safeGet(STORAGE.chatTarget);
    if (VALID_TARGETS.indexOf(ct) >= 0) state.chatTarget = ct;
    state.clearedAt = safeGet(STORAGE.clearedAt) || null;
    var tab = safeGet(STORAGE.tab);
    if (tab === "office" || tab === "chat") state.activeTab = tab;
  }

  function applyHealthBadges() {
    var hasHealth = !!state.health;
    var badges = [
      {
        ids: ["office-auto-badge", "chat-auto-badge"],
        enabled: isGeminiAutoEnabled(),
        onText: "제미나이 자동 응답 ON",
        offText: "수동 도우미",
        onTitle: "서버가 Gemini API 로 제미나이 답변을 자동으로 받아요",
        offTitle: "제미나이 답변은 응답 도우미에서 직접 전달해요",
      },
      {
        ids: ["office-groq-badge", "chat-groq-badge"],
        enabled: isGroqAutoEnabled(),
        onText: "Groq 자동 응답 ON",
        offText: "Groq 수동 도우미",
        onTitle: "서버가 Groq API 로 Groq(초고속) 답변을 자동으로 받아요",
        offTitle: "Groq(초고속) 답변은 응답 도우미에서 직접 전달해요",
      },
      {
        ids: ["office-openrouter-badge", "chat-openrouter-badge"],
        enabled: isOpenRouterAutoEnabled(),
        onText: "OpenRouter 자동 응답 ON",
        offText: "OpenRouter 수동 도우미",
        onTitle: "서버가 OpenRouter 무료 모델로 OpenRouter(무료) 답변을 자동으로 받아요",
        offTitle: "OpenRouter(무료) 답변은 응답 도우미에서 직접 전달해요",
      },
    ];
    for (var i = 0; i < badges.length; i++) {
      var spec = badges[i];
      for (var j = 0; j < spec.ids.length; j++) {
        var badge = $(spec.ids[j]);
        if (!badge) continue;
        if (!hasHealth) {
          badge.hidden = true;
          badge.textContent = "";
          badge.classList.remove("is-on", "is-off");
          continue;
        }
        var on = spec.enabled;
        badge.hidden = false;
        badge.textContent = on ? spec.onText : spec.offText;
        badge.classList.toggle("is-on", on);
        badge.classList.toggle("is-off", !on);
        badge.title = on ? spec.onTitle : spec.offTitle;
      }
    }
  }

  function applyMeetingSpeakers(data) {
    var raw = data && Array.isArray(data.meeting_speakers) ? data.meeting_speakers : null;
    var cleaned = [];
    if (raw) {
      for (var i = 0; i < raw.length; i++) {
        var s = String(raw[i] || "").trim();
        if (s && cleaned.indexOf(s) < 0) cleaned.push(s);
      }
    }
    state.meetingSpeakers = cleaned.length >= 2 ? cleaned : DEFAULT_MEETING_SPEAKERS.slice();
  }

  async function refreshHealth() {
    try {
      var data = await apiRequest("/health");
      state.health = data || null;
      state.healthAt = Date.now();
      applyMeetingSpeakers(data);
    } catch (err) {
      // /health 는 배지·안내 문구용이라 실패해도 앱 화면을 막지 않는다
      state.healthAt = Date.now();
    }
    applyHealthBadges();
    if (state.activeTab === "chat") applyComposerUI();
  }

  function maybeRefreshHealth() {
    if (!state.health || Date.now() - state.healthAt > HEALTH_REFRESH_MS) {
      refreshHealth();
    }
  }

  function enterApp() {
    state.loggingOut = false;
    $("signin-screen").hidden = true;
    $("app-screen").hidden = false;
    $("user-email").textContent = safeGet(STORAGE.email) || "";
    applyOfficePrefsUI();
    applyComposerUI();
    applyTabUI();
    refreshHealth();
    startPolling();
    refreshActive(true);
  }

  function applyTabUI() {
    var isOffice = state.activeTab === "office";
    var officeBtn = $("tab-office-btn");
    var chatBtn = $("tab-chat-btn");
    officeBtn.classList.toggle("is-active", isOffice);
    officeBtn.setAttribute("aria-selected", isOffice ? "true" : "false");
    chatBtn.classList.toggle("is-active", !isOffice);
    chatBtn.setAttribute("aria-selected", !isOffice ? "true" : "false");
    $("tab-office").hidden = !isOffice;
    $("tab-chat").hidden = isOffice;
    if (!isOffice) {
      renderChat();
      updateChatStatus();
    } else {
      renderOffice();
    }
  }

  function setActiveTab(tab) {
    if (tab !== "office" && tab !== "chat") return;
    if (state.activeTab === tab) {
      if (isLoggedIn()) refreshActive(true);
      return;
    }
    state.activeTab = tab;
    safeSet(STORAGE.tab, tab);
    applyTabUI();
    if (isLoggedIn()) refreshActive(true);
  }

  function refreshActive(force) {
    if (state.activeTab === "office") {
      refreshOffice(force);
    } else {
      refreshChat(force);
    }
  }

  // ---------------------------------------------------------------------------
  // 비서실 지시 탭
  // ---------------------------------------------------------------------------

  function applyOfficePrefsUI() {
    var pills = document.querySelectorAll("#tab-office .target-pill");
    for (var i = 0; i < pills.length; i++) {
      var pill = pills[i];
      var selected = pill.getAttribute("data-target") === state.officeTarget;
      pill.classList.toggle("is-selected", selected);
      pill.setAttribute("aria-checked", selected ? "true" : "false");
    }
  }

  function updateOfficeSyncText() {
    var text = "25초마다 새 답변을 확인해요";
    if (state.officeLastSync) text += " · 마지막 확인 " + formatClock(state.officeLastSync);
    $("office-sync").textContent = text;
  }

  async function refreshOffice(force) {
    if (!isLoggedIn()) return;
    if (state.refreshing.office) return;
    state.refreshing.office = true;
    maybeRefreshHealth();
    try {
      var data = await apiRequest("/api/agent-chat/feed?limit=" + FEED_LIMIT);
      var items = (data && data.items) || [];
      // 비서실 지시 탭에는 일회성 지시(meeting_id 없음)만 보여 준다 (회의 최종 내용정리 항목은 회의 쪽에서 표시)
      state.officeItems = items.filter(function (it) {
        return !it.meeting_id && !it.is_summary;
      });
      state.officeLastSync = new Date();
      renderOffice();
      updateOfficeSyncText();
      await ackDisplayedOffice();
    } catch (err) {
      handleApiError(err, "office");
    } finally {
      state.refreshing.office = false;
    }
  }

  async function ackDisplayedOffice() {
    // 화면에 표시된 완료 항목은 즉시 ack (pending 은 ack 하지 않는다 — 답변을 아직 못 봤으므로)
    var ids = state.officeItems
      .filter(function (it) {
        return it.status === "done" && it.reply && !it.acked && !state.acking[it.id];
      })
      .map(function (it) {
        return it.id;
      });
    if (!ids.length) return;
    ids.forEach(function (id) {
      state.acking[id] = true;
    });
    try {
      var res = await apiRequest("/api/muse-chat/ack", { method: "POST", body: { ids: ids } });
      var acked = {};
      ((res && res.acked) || []).forEach(function (id) {
        acked[id] = true;
      });
      state.officeItems.forEach(function (it) {
        if (acked[it.id]) it.acked = true;
      });
      renderOffice();
    } catch (err) {
      handleApiError(err, "office");
    } finally {
      ids.forEach(function (id) {
        delete state.acking[id];
      });
    }
  }

  function appendTyping(node) {
    var wrap = el("span", "typing");
    wrap.setAttribute("aria-hidden", "true");
    wrap.appendChild(el("i"));
    wrap.appendChild(el("i"));
    wrap.appendChild(el("i"));
    node.appendChild(wrap);
    return node;
  }

  function buildOfficeCard(item) {
    var speaker = speakerFor(item.source);
    var done = item.status === "done" && !!item.reply;
    var card = el("article", "card " + (done ? "card-done" : "card-pending"));

    var head = el("header", "card-head");
    head.appendChild(el("span", "chip chip-" + speaker.key, speaker.name));
    var time = el("time", "time", formatTime(item.created_at));
    if (item.created_at) time.dateTime = item.created_at;
    head.appendChild(time);
    var statusText = done ? (item.acked ? "확인됨" : "답변 도착") : "답변 대기 중";
    head.appendChild(el("span", "status-chip " + (done ? "status-done" : "status-pending"), statusText));
    card.appendChild(head);

    card.appendChild(el("p", "card-question", item.message || ""));

    var answer = el("div", "card-answer");
    if (done) {
      answer.appendChild(el("div", "answer-meta", speaker.name + "의 답변"));
      answer.appendChild(el("p", "answer-text", item.reply));
    } else {
      var pendingManual = isPendingManual(item);
      var waitingText = "답변을 기다리고 있어요";
      if (pendingManual) {
        waitingText = speaker.name + " 답변을 아래 도우미에서 전달해 주세요";
      } else if (isPendingAuto(item)) {
        waitingText = speaker.name + "가 자동으로 답변을 준비하고 있어요";
      }
      var waiting = el("p", "answer-waiting", waitingText);
      if (!pendingManual) appendTyping(waiting);
      answer.appendChild(waiting);
    }
    card.appendChild(answer);
    if (isPendingManual(item)) {
      card.appendChild(buildManualHelper(item));
    }
    return card;
  }

  function renderOffice() {
    var list = $("office-list");
    if (!list) return;
    var focusInfo = captureManualFocus();
    list.textContent = "";
    var items = state.officeItems.slice().sort(function (a, b) {
      return String(b.created_at || "").localeCompare(String(a.created_at || ""));
    });
    for (var i = 0; i < items.length; i++) {
      list.appendChild(buildOfficeCard(items[i]));
    }
    $("office-empty").hidden = items.length > 0;
    restoreManualFocus(focusInfo);
  }

  async function sendOffice(ev) {
    if (ev) ev.preventDefault();
    var input = $("office-input");
    var message = String(input.value || "").trim();
    if (!message || state.sendingOffice) return;
    state.sendingOffice = true;
    $("office-send").disabled = true;
    try {
      await apiRequest("/api/muse-chat/send", {
        method: "POST",
        body: { message: message, meeting_turns: 1, target: state.officeTarget },
      });
      input.value = "";
      showToast("지시를 보냈어요. 답변이 오면 이 화면에 바로 표시돼요.");
      await refreshOffice(true);
    } catch (err) {
      handleApiError(err, "office");
    } finally {
      state.sendingOffice = false;
      $("office-send").disabled = false;
    }
  }

  // ---------------------------------------------------------------------------
  // 에이전트 채팅방 탭
  // ---------------------------------------------------------------------------

  function applyComposerUI() {
    var modeButtons = document.querySelectorAll(".mode-btn");
    for (var i = 0; i < modeButtons.length; i++) {
      var btn = modeButtons[i];
      var active = btn.getAttribute("data-mode") === state.chatMode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-checked", active ? "true" : "false");
    }
    var isMeeting = state.chatMode === "meeting";
    $("turns-row").hidden = !isMeeting;
    $("chat-target-row").hidden = isMeeting;

    var turnPills = document.querySelectorAll(".turn-pill");
    for (var j = 0; j < turnPills.length; j++) {
      var pill = turnPills[j];
      var modeAttr = pill.getAttribute("data-meeting-mode");
      var sel;
      if (modeAttr) {
        sel = state.chatMeetingMode === modeAttr;
      } else {
        sel = state.chatMeetingMode === "turns" && parseInt(pill.getAttribute("data-turns"), 10) === state.chatTurns;
      }
      pill.classList.toggle("is-selected", sel);
      pill.setAttribute("aria-checked", sel ? "true" : "false");
    }

    var targetPills = document.querySelectorAll("#chat-target-row .pill");
    for (var k = 0; k < targetPills.length; k++) {
      var tp = targetPills[k];
      var tsel = tp.getAttribute("data-chat-target") === state.chatTarget;
      tp.classList.toggle("is-selected", tsel);
      tp.setAttribute("aria-checked", tsel ? "true" : "false");
    }

    var copy = composerCopy();
    $("chat-input").placeholder = copy.placeholder;
    $("chat-hint").textContent = copy.hint;
  }

  function composeSequence(n) {
    // 기본 순환: 피클AI → 제미나이(Gemini) → … (/health.meeting_speakers 값을 우선 사용)
    var speakers = (state.meetingSpeakers && state.meetingSpeakers.length >= 2)
      ? state.meetingSpeakers
      : DEFAULT_MEETING_SPEAKERS;
    var names = [];
    for (var i = 0; i < n; i++) {
      names.push(speakerForSourceName(speakers[i % speakers.length]).name);
    }
    return names.join(" → ");
  }

  function speakerForSourceName(source) {
    return speakerFor(source);
  }

  // 자동 응답 대상(gemini·groq·openrouter)의 /health 기준 안내 문구(회의 입력창 안내용)
  function speakerAutoCopy(source) {
    if (!state.health) return "";
    if (source !== "gemini" && source !== "groq" && source !== "openrouter") return "";
    var name = speakerForSourceName(source).name;
    var subjectParticle = source === "groq" ? "은" : "는";
    if (isSourceAutoEnabled(source)) {
      return " " + name + subjectParticle + " 서버가 자동으로 답해요.";
    }
    return " " + name + " 차례는 수동 도우미로 답해요.";
  }

  function composerCopy() {
    if (state.chatMode === "meeting") {
      var speakers = (state.meetingSpeakers && state.meetingSpeakers.length >= 2)
        ? state.meetingSpeakers
        : DEFAULT_MEETING_SPEAKERS;
      var firstSpeaker = speakerForSourceName(speakers[0]).name;
      var autoNotes = "";
      for (var i = 0; i < speakers.length; i++) {
        var note = speakerAutoCopy(speakers[i]);
        if (note && autoNotes.indexOf(note) < 0) autoNotes += note;
      }
      if (state.chatMeetingMode !== "turns") {
        var label = meetingModeLabel(state.chatMeetingMode);
        var placeholder = label + " 자동 회의 주제를 적어 주세요 (" + firstSpeaker + "가 먼저 시작해요)";
        var hint;
        if (state.chatMeetingMode === "unlimited") {
          hint = "무제한 자동 회의 · [회의 중단]을 누를 때까지 계속 이어져요. 중간에 멈추지 않으면 Render 무료 서버가 잠들 때까지 돌 수 있어요." + autoNotes;
        } else if (state.chatMeetingMode === "1h") {
          hint = "1시간 자동 회의 · 1시간 동안 [회의 중단]을 누를 때까지 순서대로 이어서 답해요." + autoNotes;
        } else {
          hint = "1일 자동 회의 · 24시간 동안 [회의 중단]을 누를 때까지 순서대로 이어서 답해요." + autoNotes;
        }
        return { placeholder: placeholder, hint: hint };
      }
      var n = state.chatTurns;
      return {
        placeholder: n + "턴 회의 주제를 적어 주세요 (" + firstSpeaker + "가 먼저 시작해요)",
        hint: n + "턴 자동 회의 · " + composeSequence(n) + " 순서로 이어서 답해요. 회의 중에는 새 안건을 만들지 않아요." + autoNotes,
      };
    }
    var name = targetName(state.chatTarget);
    var onceNote = "";
    if (state.health && isSourceAutoEnabled(state.chatTarget)) {
      onceNote = " 서버가 자동으로 답해요.";
    } else if (state.health && isManualSource(state.chatTarget) && state.chatTarget !== "cookie") {
      onceNote = " 답변은 아래 응답 도우미로 전달해요.";
    }
    return {
      placeholder: name + "에게 한 번만 물어볼 내용을 적어 주세요",
      hint: "1회 질문 · " + name + "에게 한 번 물어보고 답을 받아요." + onceNote,
    };
  }

  function setChatMode(mode) {
    if (mode !== "once" && mode !== "meeting") return;
    state.chatMode = mode;
    safeSet(STORAGE.chatMode, mode);
    applyComposerUI();
  }

  function setChatTurns(turns) {
    if (VALID_TURNS.indexOf(turns) < 0) return;
    state.chatTurns = turns;
    state.chatMeetingMode = "turns";
    safeSet(STORAGE.chatTurns, String(turns));
    safeSet(STORAGE.chatMeetingMode, "turns");
    applyComposerUI();
  }

  function setChatMeetingMode(mode) {
    if (VALID_MEETING_MODES.indexOf(mode) < 0) return;
    state.chatMeetingMode = mode;
    safeSet(STORAGE.chatMeetingMode, mode);
    applyComposerUI();
  }

  function setChatTarget(target) {
    if (VALID_TARGETS.indexOf(target) < 0) return;
    state.chatTarget = target;
    safeSet(STORAGE.chatTarget, target);
    applyComposerUI();
  }

  function getVisibleFeed() {
    if (!state.clearedAt) return state.feedItems.slice();
    return state.feedItems.filter(function (it) {
      return String(it.created_at || "") > state.clearedAt;
    });
  }

  function updateChatSyncText() {
    var text = "28초마다 새 메시지를 불러와요";
    if (state.chatLastSync) text += " · 마지막 동기화 " + formatClock(state.chatLastSync);
    $("chat-sync").textContent = text;
  }

  function updateChatStatus() {
    var statusEl = $("chat-status");
    var pendingItems = state.feedItems.filter(function (it) {
      return it.status === "pending";
    });
    if (pendingItems.length) {
      var onlySummary = pendingItems.every(function (it) {
        return !!it.is_summary;
      });
      statusEl.textContent = onlySummary ? "피클이 최종 내용을 정리하는 중..." : "다음 답변을 기다려요";
      statusEl.classList.add("is-waiting");
    } else {
      statusEl.textContent = "대기 중인 질문이 없어요";
      statusEl.classList.remove("is-waiting");
    }
    $("chat-restore").hidden = !state.clearedAt;
    var visible = getVisibleFeed();
    $("chat-clear").disabled = visible.length === 0;
  }

  async function refreshChat(force) {
    if (!isLoggedIn()) return;
    if (state.refreshing.chat) return;
    state.refreshing.chat = true;
    maybeRefreshHealth();
    try {
      var data = await apiRequest("/api/agent-chat/feed?limit=" + FEED_LIMIT);
      state.feedItems = (data && data.items) || [];
      state.chatLastSync = new Date();
      renderChat();
      updateChatStatus();
      updateChatSyncText();
      await ackDisplayedChat();
    } catch (err) {
      handleApiError(err, "chat");
    } finally {
      state.refreshing.chat = false;
    }
  }

  async function ackDisplayedChat() {
    // 화면에 실제로 표시된(정리로 숨기지 않은) 완료 항목만 즉시 ack
    var ids = getVisibleFeed()
      .filter(function (it) {
        return it.status === "done" && it.reply && !it.acked && !state.acking[it.id];
      })
      .map(function (it) {
        return it.id;
      });
    if (!ids.length) return;
    ids.forEach(function (id) {
      state.acking[id] = true;
    });
    try {
      var res = await apiRequest("/api/muse-chat/ack", { method: "POST", body: { ids: ids } });
      var acked = {};
      ((res && res.acked) || []).forEach(function (id) {
        acked[id] = true;
      });
      state.feedItems.forEach(function (it) {
        if (acked[it.id]) it.acked = true;
      });
    } catch (err) {
      handleApiError(err, "chat");
    } finally {
      ids.forEach(function (id) {
        delete state.acking[id];
      });
    }
  }

  function buildMeBubble(text, badgeText, createdAt) {
    var row = el("div", "msg msg-me");
    var wrap = el("div", "bubble-wrap");
    var meta = el("div", "meta meta-me");
    if (badgeText) meta.appendChild(el("span", "badge badge-meeting", badgeText));
    meta.appendChild(el("span", "name name-me", "나"));
    var time = el("span", "time", formatTime(createdAt));
    meta.appendChild(time);
    wrap.appendChild(meta);
    wrap.appendChild(el("div", "bubble bubble-me", text));
    row.appendChild(wrap);
    return row;
  }

  function buildAiRow(speaker, badgeText, createdAt) {
    var row = el("div", "msg msg-ai msg-" + speaker.key);
    var avatar = el("div", "avatar avatar-" + speaker.key, speaker.avatar);
    avatar.setAttribute("aria-hidden", "true");
    row.appendChild(avatar);
    var wrap = el("div", "bubble-wrap");
    var meta = el("div", "meta meta-ai");
    meta.appendChild(el("span", "name name-" + speaker.key, speaker.name));
    if (badgeText) meta.appendChild(el("span", "badge badge-meeting", badgeText));
    meta.appendChild(el("span", "time", formatTime(createdAt)));
    wrap.appendChild(meta);
    row.appendChild(wrap);
    return { row: row, wrap: wrap };
  }

  function buildAiBubble(speaker, text, badgeText, createdAt) {
    var parts = buildAiRow(speaker, badgeText, createdAt);
    parts.wrap.appendChild(el("div", "bubble bubble-ai bubble-" + speaker.key, text));
    return parts.row;
  }

  function buildPendingBubble(speaker, badgeText, createdAt, customText, showTyping) {
    var parts = buildAiRow(speaker, badgeText, createdAt);
    var text = customText || (speaker.name + "가 답변을 준비하고 있어요");
    var bubble = el("div", "bubble bubble-ai bubble-pending bubble-" + speaker.key, text);
    if (showTyping !== false) appendTyping(bubble);
    parts.wrap.appendChild(bubble);
    return parts.row;
  }

  function buildRelayBadge(text, isPending) {
    var badge = el("div", "relay-badge" + (isPending ? " is-pending" : ""), text);
    badge.setAttribute("role", "note");
    return badge;
  }

  function buildFeedNodes(item) {
    var nodes = [];
    if (item && item.is_summary) return nodes; // 최종 내용정리는 회의 끝의 전용 카드로 그린다
    var isMeeting = !!item.meeting_id;
    var parsed = parseMeetingMessage(item.message);
    var speaker = speakerFor(item.source);
    var mode = isMeeting ? meetingModeOf(item, parsed) : "turns";
    var isDuration = isMeeting && mode !== "turns";
    var modeLabel = isDuration ? meetingModeLabel(mode) : null;
    var turn = isMeeting ? (parseInt(item.turn_index, 10) || parsed.turn || 1) : null;
    var max = isMeeting && !isDuration ? (parseInt(item.max_turns, 10) || parsed.max || 1) : null;
    var badgeText = isMeeting
      ? (isDuration ? "회의 " + turn + "턴 · " + modeLabel : "회의 " + turn + "/" + max)
      : null;
    var relayBase = isMeeting
      ? (isDuration ? "회의 " + turn + "턴 · " + modeLabel : "회의 " + turn + "/" + max)
      : "";
    var stopped = isMeeting && (!!item.meeting_stopped || item.status === "stopped");

    if (!isMeeting || turn === 1) {
      // 사용자(나)의 지시: 오른쪽 노란 말풍선. 회의 머리말은 떼고 주제/지시 원문만 깔끔하게 표시
      var bodyText = isMeeting ? (parsed.body || parsed.topic || "") : String(item.message || "");
      nodes.push(buildMeBubble(bodyText, badgeText, item.created_at));
    } else {
      // 2턴 이후 중계문: 노란 말풍선 대신 가운데 한 줄 배지 (펼치기 없음)
      var relayLabel = item.reply
        ? relayBase + " · " + speaker.name + "에게 전달 완료"
        : (stopped
          ? relayBase + " · " + speaker.name + " 답변 취소"
          : relayBase + " · " + speaker.name + "에게 전달 중");
      nodes.push(buildRelayBadge(relayLabel, item.status === "pending"));
    }

    if (stopped && !item.reply) {
      // 중단·만료로 취소된 대기 턴: 답변을 기다리지 않고 종료 안내만 표시
      if (turn === 1) {
        var stopText = item.meeting_stop_reason === "expired"
          ? "회의 시간 만료 · " + speaker.name + " 답변 취소"
          : "회의 중단됨 · " + speaker.name + " 답변 취소";
        nodes.push(buildRelayBadge(stopText, false));
      }
    } else if (item.reply) {
      nodes.push(buildAiBubble(speaker, item.reply, badgeText, item.replied_at || item.created_at));
    } else if (item.status === "pending") {
      if (isPendingManual(item)) {
        nodes.push(buildPendingBubble(
          speaker,
          badgeText,
          item.created_at,
          speaker.name + " 답변을 아래 도우미에서 전달해 주세요",
          false
        ));
        nodes.push(buildManualHelperRow(item));
      } else if (isPendingAuto(item)) {
        nodes.push(buildPendingBubble(
          speaker,
          badgeText,
          item.created_at,
          speaker.name + "가 자동으로 답변을 준비하고 있어요"
        ));
      } else {
        nodes.push(buildPendingBubble(speaker, badgeText, item.created_at));
      }
    }
    return nodes;
  }

  // 진행 중인(대기 턴이 있고 중단·만료되지 않은) 회의 목록
  function getActiveMeetings() {
    var list = [];
    var byId = {};
    for (var i = 0; i < state.feedItems.length; i++) {
      var it = state.feedItems[i];
      if (!it.meeting_id) continue;
      if (it.status !== "pending") continue;
      if (it.meeting_stopped) continue;
      if (isMeetingExpired(it)) continue;
      if (byId[it.meeting_id]) continue;
      var parsed = parseMeetingMessage(it.message);
      var mode = meetingModeOf(it, parsed);
      var entry = {
        meeting_id: it.meeting_id,
        topic: it.topic || parsed.topic || "회의",
        mode: mode,
        turn: parseInt(it.turn_index, 10) || parsed.turn || 1,
        ends_at: it.meeting_ends_at || null,
      };
      byId[it.meeting_id] = entry;
      list.push(entry);
    }
    return list;
  }

  function formatRemaining(endsAt) {
    if (!endsAt) return "";
    var ms = Date.parse(endsAt) - Date.now();
    if (isNaN(ms) || ms <= 0) return "곧 종료";
    var min = Math.ceil(ms / 60000);
    if (min >= 1440) {
      var d = Math.floor(min / 1440);
      var h = Math.floor((min % 1440) / 60);
      return "남은 " + d + "일 " + h + "시간";
    }
    if (min >= 60) {
      var hh = Math.floor(min / 60);
      var mm = min % 60;
      return "남은 " + hh + "시간 " + mm + "분";
    }
    return "남은 " + min + "분";
  }

  function renderMeetingBanner() {
    var banner = $("meeting-banner");
    if (!banner) return;
    var meetings = getActiveMeetings();
    banner.textContent = "";
    if (!meetings.length) {
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    for (var i = 0; i < meetings.length; i++) {
      var m = meetings[i];
      var row = el("div", "meeting-banner-item");
      var info = el("div", "meeting-banner-info");
      var label = m.mode === "turns" ? "턴 자동 회의" : meetingModeLabel(m.mode) + " 자동 회의";
      info.appendChild(el("span", "meeting-banner-title", "진행 중 · " + label));
      var metaText = m.turn + "턴 · " + m.topic + (m.ends_at ? " · " + formatRemaining(m.ends_at) : "");
      info.appendChild(el("span", "meeting-banner-meta", metaText));
      var btn = el("button", "btn-stop-meeting", "회의 중단");
      btn.type = "button";
      btn.setAttribute("data-meeting-id", m.meeting_id);
      btn.setAttribute("data-meeting-mode", m.mode);
      btn.setAttribute("aria-label", label + " 회의 중단");
      row.appendChild(info);
      row.appendChild(btn);
      banner.appendChild(row);
    }
  }

  async function stopMeeting(meetingId) {
    if (!meetingId || state.stoppingMeeting) return;
    var ok = window.confirm("진행 중인 회의를 중단할까요?\n중단하면 대기 중인 다음 턴과 자동 답변이 바로 멈춰요.");
    if (!ok) return;
    state.stoppingMeeting = true;
    try {
      await apiRequest("/api/muse-chat/stop-meeting", {
        method: "POST",
        body: { meeting_id: meetingId },
      });
      showToast("회의를 중단했어요.");
      await refreshChat(true);
    } catch (err) {
      handleApiError(err, "chat");
    } finally {
      state.stoppingMeeting = false;
    }
  }

  function buildSummarySection(summary, meetingId, standalone) {
    var mid = meetingId || (summary && summary.summary_of_meeting_id) || "";
    var done = !!summary && summary.status === "done" && !!summary.reply;
    if (!done) {
      var pending = el("div", "summary-pending" + (standalone ? " summary-standalone" : ""), "피클이 최종 내용을 정리하는 중...");
      pending.setAttribute("role", "status");
      pending.setAttribute("data-summary-of", mid);
      appendTyping(pending);
      return pending;
    }
    var card = el("section", "summary-card" + (standalone ? " summary-standalone" : ""));
    card.setAttribute("data-summary-of", mid);
    card.setAttribute("data-summary-id", summary.id);
    card.setAttribute("aria-label", "피클 최종 내용정리");
    var key = "summary:" + summary.id;
    var head = el("div", "summary-head");
    var titleWrap = el("div", "summary-title-wrap");
    titleWrap.appendChild(el("span", "summary-avatar", "피"));
    titleWrap.appendChild(el("span", "summary-title", "피클 최종 내용정리"));
    head.appendChild(titleWrap);
    var btn = el(
      "button",
      "summary-copy-btn" + (copyFeedbackState[key] ? " is-copied" : ""),
      copyButtonLabel(key, "정리 복사")
    );
    btn.type = "button";
    btn.setAttribute("data-copy-key", key);
    btn.setAttribute("data-copy-label", "정리 복사");
    btn.setAttribute("aria-label", "피클 최종 내용정리 복사");
    btn.addEventListener("click", function () {
      copySummaryText(summary.id, mid);
    });
    head.appendChild(btn);
    card.appendChild(head);
    var topic = String(summary.topic || "");
    if (topic) card.appendChild(el("div", "summary-topic", "주제: " + topic));
    card.appendChild(el("p", "summary-text", summary.reply));
    return card;
  }

  function buildMeetingActions(meetingId) {
    var row = el("div", "meeting-actions");
    var key = "meeting:" + meetingId;
    var btn = el(
      "button",
      "meeting-copy-btn" + (copyFeedbackState[key] ? " is-copied" : ""),
      copyButtonLabel(key, "전체 복사")
    );
    btn.type = "button";
    btn.setAttribute("data-copy-key", key);
    btn.setAttribute("data-copy-label", "전체 복사");
    btn.setAttribute("aria-label", "이 회의 전체 내용을 텍스트로 복사");
    btn.addEventListener("click", function () {
      copyMeetingTranscript(meetingId);
    });
    row.appendChild(btn);
    return row;
  }

  function renderChat() {
    var feed = $("chat-feed");
    if (!feed) return;
    renderMeetingBanner();
    var nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 140;
    var prevScrollTop = feed.scrollTop;
    var focusInfo = captureManualFocus();
    var visible = getVisibleFeed();

    // 회의별 최종 내용정리 항목(summary_of_meeting_id)과 회의 마지막 턴 위치를 찾는다
    var summaryByMeeting = {};
    var lastMeetingIndex = {};
    for (var s = 0; s < visible.length; s++) {
      var v = visible[s];
      if (v.is_summary) {
        if (v.summary_of_meeting_id) summaryByMeeting[v.summary_of_meeting_id] = v;
        continue;
      }
      if (v.meeting_id) lastMeetingIndex[v.meeting_id] = s;
    }

    feed.textContent = "";
    var fragment = document.createDocumentFragment();
    for (var i = 0; i < visible.length; i++) {
      var item = visible[i];
      if (item.is_summary) {
        // 회의 턴이 화면에 없고 요약만 보이는 경우에는 그 자리에 따로 표시한다
        var smid = item.summary_of_meeting_id || "";
        if (!lastMeetingIndex.hasOwnProperty(smid)) {
          fragment.appendChild(buildSummarySection(item, smid, true));
        }
        continue;
      }
      var nodes = buildFeedNodes(item);
      for (var j = 0; j < nodes.length; j++) fragment.appendChild(nodes[j]);
      if (item.meeting_id && lastMeetingIndex[item.meeting_id] === i) {
        // 회의 종료 지점: 피클 최종 내용정리 카드(또는 정리 중 배지) + 이 회의 전체 복사 버튼
        var summary = summaryByMeeting[item.meeting_id] || null;
        if (summary) fragment.appendChild(buildSummarySection(summary, item.meeting_id, false));
        fragment.appendChild(buildMeetingActions(item.meeting_id));
      }
    }
    feed.appendChild(fragment);

    var empty = $("chat-empty");
    if (!visible.length) {
      empty.hidden = false;
      empty.textContent = state.clearedAt
        ? "화면을 정리했어요. '되돌리기'를 누르면 다시 볼 수 있어요."
        : "아직 대화가 없어요. 첫 질문이나 회의를 시작해 보세요.";
    } else {
      empty.hidden = true;
    }
    $("chat-restore").hidden = !state.clearedAt;

    if (state.forceScrollChat || (nearBottom && !focusInfo)) {
      feed.scrollTop = feed.scrollHeight;
      state.forceScrollChat = false;
    } else if (focusInfo) {
      feed.scrollTop = prevScrollTop;
    }
    restoreManualFocus(focusInfo);
  }

  function clearChat() {
    var visible = getVisibleFeed();
    if (!visible.length) return;
    var latest = "";
    for (var i = 0; i < visible.length; i++) {
      var ts = String(visible[i].created_at || "");
      if (ts > latest) latest = ts;
    }
    if (!latest) return;
    state.clearedAt = latest;
    safeSet(STORAGE.clearedAt, latest);
    renderChat();
    updateChatStatus();
  }

  function restoreChat() {
    state.clearedAt = null;
    safeRemove(STORAGE.clearedAt);
    renderChat();
    updateChatStatus();
  }

  async function sendChat(ev) {
    if (ev) ev.preventDefault();
    var input = $("chat-input");
    var message = String(input.value || "").trim();
    if (!message || state.sendingChat) return;
    state.sendingChat = true;
    $("chat-send").disabled = true;
    var body;
    if (state.chatMode === "meeting") {
      if (state.chatMeetingMode === "turns") {
        body = { message: message, meeting_turns: state.chatTurns, meeting_mode: "turns" };
      } else {
        body = { message: message, meeting_turns: 1, meeting_mode: state.chatMeetingMode };
      }
    } else {
      body = { message: message, meeting_turns: 1, target: state.chatTarget };
    }
    try {
      await apiRequest("/api/muse-chat/send", { method: "POST", body: body });
      input.value = "";
      state.forceScrollChat = true;
      await refreshChat(true);
    } catch (err) {
      handleApiError(err, "chat");
    } finally {
      state.sendingChat = false;
      $("chat-send").disabled = false;
    }
  }

  // ---------------------------------------------------------------------------
  // 폴링: 비서실 지시 25초 / 에이전트 채팅방 28초
  // ---------------------------------------------------------------------------

  function startPolling() {
    stopPolling();
    state.timers.office = setInterval(function () {
      if (state.activeTab === "office" && document.visibilityState !== "hidden") refreshOffice(false);
    }, POLL_OFFICE_MS);
    state.timers.chat = setInterval(function () {
      if (state.activeTab === "chat" && document.visibilityState !== "hidden") refreshChat(false);
    }, POLL_CHAT_MS);
  }

  function stopPolling() {
    if (state.timers.office) clearInterval(state.timers.office);
    if (state.timers.chat) clearInterval(state.timers.chat);
    state.timers.office = null;
    state.timers.chat = null;
  }

  // ---------------------------------------------------------------------------
  // 이벤트 연결 & 시작
  // ---------------------------------------------------------------------------

  function bindEvents() {
    $("tab-office-btn").addEventListener("click", function () {
      setActiveTab("office");
    });
    $("tab-chat-btn").addEventListener("click", function () {
      setActiveTab("chat");
    });
    $("logout-button").addEventListener("click", logout);

    var officePills = document.querySelectorAll("#tab-office .target-pill");
    for (var i = 0; i < officePills.length; i++) {
      officePills[i].addEventListener("click", function () {
        var target = this.getAttribute("data-target");
        if (VALID_TARGETS.indexOf(target) < 0) return;
        state.officeTarget = target;
        safeSet(STORAGE.officeTarget, target);
        applyOfficePrefsUI();
        $("office-hint").textContent = targetName(target) + "에게 1회 질문을 보내요.";
      });
    }

    $("office-form").addEventListener("submit", sendOffice);
    $("office-refresh").addEventListener("click", function () {
      refreshOffice(true);
    });

    var modeButtons = document.querySelectorAll(".mode-btn");
    for (var j = 0; j < modeButtons.length; j++) {
      modeButtons[j].addEventListener("click", function () {
        setChatMode(this.getAttribute("data-mode"));
      });
    }
    var turnPills = document.querySelectorAll(".turn-pill");
    for (var k = 0; k < turnPills.length; k++) {
      turnPills[k].addEventListener("click", function () {
        var meetingMode = this.getAttribute("data-meeting-mode");
        if (meetingMode) {
          setChatMeetingMode(meetingMode);
          return;
        }
        setChatTurns(parseInt(this.getAttribute("data-turns"), 10));
      });
    }
    $("meeting-banner").addEventListener("click", function (ev) {
      var target = ev.target;
      while (target && target !== this && !(target.classList && target.classList.contains("btn-stop-meeting"))) {
        target = target.parentNode;
      }
      if (!target || target === this) return;
      stopMeeting(target.getAttribute("data-meeting-id"));
    });
    var targetPills = document.querySelectorAll("#chat-target-row .pill");
    for (var m = 0; m < targetPills.length; m++) {
      targetPills[m].addEventListener("click", function () {
        setChatTarget(this.getAttribute("data-chat-target"));
      });
    }

    $("chat-form").addEventListener("submit", sendChat);
    $("chat-clear").addEventListener("click", clearChat);
    $("chat-restore").addEventListener("click", restoreChat);
    $("chat-copy-all").addEventListener("click", copyAllConversation);

    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && isLoggedIn()) refreshActive(true);
    });
  }

  function init() {
    bindEvents();
    restorePrefs();
    if (isLoggedIn()) {
      enterApp();
    } else {
      showSignin("");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  // 디버그·검증용 공개 헬퍼 (비밀값 없음)
  window.AIOffice = {
    parseMeetingMessage: parseMeetingMessage,
    parseMeetingHeader: parseMeetingHeader,
    meetingModeOf: meetingModeOf,
    getActiveMeetings: getActiveMeetings,
    getVisibleFeed: getVisibleFeed,
    speakerFor: speakerFor,
    targetName: targetName,
    composeSequence: composeSequence,
    getConfig: getConfig,
    getHealth: function () { return state.health; },
    isGeminiAutoEnabled: isGeminiAutoEnabled,
    isGroqAutoEnabled: isGroqAutoEnabled,
    isOpenRouterAutoEnabled: isOpenRouterAutoEnabled,
    isSourceAutoEnabled: isSourceAutoEnabled,
    getMeetingSpeakers: function () { return state.meetingSpeakers.slice(); },
    isPendingCookie: isPendingCookie,
    isPendingGemini: isPendingGemini,
    isPendingGeminiAuto: isPendingGeminiAuto,
    isPendingGroq: isPendingGroq,
    isPendingOpenRouter: isPendingOpenRouter,
    isPendingAuto: isPendingAuto,
    isPendingManual: isPendingManual,
    isManualSource: isManualSource,
    buildCookieQuestion: buildCookieQuestion,
    copyTextToClipboard: copyTextToClipboard,
    buildMeetingCopyText: buildMeetingCopyText,
    buildSummaryCopyText: buildSummaryCopyText,
    buildFullCopyText: buildFullCopyText,
    copyAllConversation: copyAllConversation,
    POLL_OFFICE_MS: POLL_OFFICE_MS,
    POLL_CHAT_MS: POLL_CHAT_MS,
  };
})();
