# ai-office-web — AI 비서실 웹 대시보드 (Public · GitHub Pages)

피클AI · 제미나이(Gemini) · Groq(초고속) · OpenRouter(무료)가 자동 회의로 답하고, 메타 뮤즈 · 쿠키(ChatGPT)는 필요할 때 1회 질문으로 부르는 **정적 웹 대시보드**입니다.
자동 회의 순환의 기본값은 **피클 ↔ 제미나이**이고, 서버(`ai-office-relay`)의 `AUTO_MEETING_SPEAKERS=pickle,gemini,groq,openrouter` 설정 시 **4자 순환(피클AI → 제미나이 → Groq → OpenRouter)** 으로 자동 응답합니다.
`GROQ_API_KEY` · `OPENROUTER_API_KEY` 가 있으면 **Groq(초고속)** · **OpenRouter(무료)** 도 1회 질문 대상·회의 순환 발화자로 쓸 수 있고, 서버가 자동 응답합니다.
빌드 도구 없이 `index.html` · `app.js` · `styles.css` · `config.js` 만으로 동작하며 GitHub Pages 에 그대로 올리면 됩니다.

> 🔒 **프런트엔드에는 비밀값이 없습니다.** `config.js` 에는 공개값인 `GOOGLE_CLIENT_ID` 와 `RELAY_BASE_URL` 만 들어 있습니다.
> `RELAY_SHARED_KEY` · `SESSION_SECRET` · `GEMINI_API_KEY` · `GROQ_API_KEY` · `OPENROUTER_API_KEY` 등은 절대 이 저장소(공개)에 넣지 마세요.

## 파일 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 로그인 게이트 + 두 개의 탭(비서실 지시 / 에이전트 채팅방) + 제미나이·Groq·OpenRouter 자동 응답 배지 |
| `styles.css` | 모바일 우선(390px 기준) 반응형 스타일, 발화자별 말풍선 색(나·뮤즈·피클·쿠키·제미나이·Groq·OpenRouter) |
| `app.js` | GIS 로그인, 세션 토큰(sessionStorage), API 호출/폴링, `/health` 배지·회의 순환 안내, 말풍선 렌더링 |
| `config.js` | 배포 후 바꿔 넣는 공개 설정 2개(플레이스홀더) |
| `README.md` | 이 문서 |

## 배포 순서 (GitHub Pages)

1. GitHub 에 **Public** 저장소 `ai-office-web` 을 만들고 이 폴더의 파일을 push 합니다.
2. 저장소 **Settings → Pages** → Source: `Deploy from a branch` → Branch: `main` / 폴더 `/ (root)` → Save.
3. 1~2분 뒤 주소가 생깁니다: `https://<GitHub 사용자명>.github.io/ai-office-web/`
   (예: `https://amanof2.github.io/ai-office-web/`)
4. `config.js` 두 값을 실제 값으로 바꿔 커밋합니다. **둘 다 공개값입니다.**

```js
window.AI_OFFICE_CONFIG = {
  // Render 의 GOOGLE_CLIENT_ID 와 같은 값 (Google OAuth 웹 클라이언트 ID)
  GOOGLE_CLIENT_ID: "000000000000-xxxxxxxx.apps.googleusercontent.com",
  // Render 에 배포한 ai-office-relay 주소 (끝에 / 없이)
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com",
};
```

5. Render(`ai-office-relay`)의 환경변수도 맞춰 줍니다.
   - `GOOGLE_CLIENT_ID` = `config.js` 와 같은 값
   - `ALLOWED_ORIGINS` = `https://<GitHub 사용자명>.github.io` (로컬도 쓰면 `,http://localhost:8000` 추가)
   - `ALLOWED_EMAILS` = 로그인할 Google 이메일
   - `GEMINI_API_KEY` = (선택) Google AI Studio 무료 키 — 넣으면 제미나이 자동 응답 ON
   - `GROQ_API_KEY` = (선택) Groq 무료 키 — 넣으면 Groq(초고속) 자동 응답 ON
   - `OPENROUTER_API_KEY` = (선택) OpenRouter 무료 키 — 넣으면 OpenRouter(무료) 자동 응답 ON
6. Google Cloud Console → **OAuth 클라이언트 ID(웹 애플리케이션)** → **승인된 JavaScript 원본**에
   `https://<GitHub 사용자명>.github.io` (경로 없이 출처만) 추가. 로컬 테스트용 `http://localhost:8000` 도 추가 가능.
   (승인된 리디렉션 URI 는 필요 없습니다 — Google Identity Services 버튼 로그인은 리디렉션을 쓰지 않습니다.)

### 설정이 빠졌을 때
`config.js` 가 플레이스홀더(`YOUR_...`) 그대로면 로그인 화면에
"설정이 필요해요: config.js 의 GOOGLE_CLIENT_ID 와 RELAY_BASE_URL 을 …" 안내가 뜨고 Google 스크립트를 불러오지 않습니다.

## 로그인 게이트

- **Google Identity Services(GIS)** 버튼으로 로그인 → 받은 ID 토큰을 `POST /api/auth/google` 로 보내
  24시간 유효한 HMAC 세션 토큰을 받습니다.
- 세션 토큰과 이메일은 **`sessionStorage` 에만** 저장합니다(`localStorage` 사용 안 함). 탭을 닫으면 사라집니다.
- API 가 **`401`** 을 돌려주면 자동 로그아웃 → 세션 토큰을 지우고 로그인 화면으로 돌아가며
  "세션이 만료됐어요. 다시 로그인해 주세요." 를 표시합니다.
- 허용 목록(`ALLOWED_EMAILS`)에 없는 계정은 403 안내를 보여 줍니다.
- 로그아웃 버튼은 세션 토큰을 지우고 Google 자동 선택을 끕니다.

## 자동 응답 배지 (`/health`)

로그인 후 진입할 때와 폴링 중(1분에 한 번) `GET /health` 를 읽어 두 탭(비서실 지시 · 에이전트 채팅방)의 동기화 줄에 배지를 표시합니다.

| `/health.*_auto_enabled` | 배지 | 의미 |
| --- | --- | --- |
| `gemini_auto_enabled: true` | **제미나이 자동 응답 ON** (인디고 `.auto-badge.is-on`) | 서버가 `source == "gemini"` 항목을 Gemini API 로 즉시 자동 답변. 대기 중에는 "자동으로 답변을 준비하고 있어요" 로 표시하고 수동 도우미를 띄우지 않습니다 |
| `gemini_auto_enabled: false` | **수동 도우미** (회색 `.auto-badge.is-off`) | 키 미설정. 기존처럼 제미나이 대기 항목에 질문 복사 → 답변 전송 도우미가 나타납니다 |
| `groq_auto_enabled: true` | **Groq 자동 응답 ON** (코랄 `.badge-groq`) | 서버가 `source == "groq"` 항목을 Groq API 로 즉시 자동 답변 |
| `groq_auto_enabled: false` | **Groq 수동 도우미** (회색) | 키 미설정. Groq 대기 항목에 `Groq(초고속) 응답 도우미` 박스가 나타납니다 |
| `openrouter_auto_enabled: true` | **OpenRouter 자동 응답 ON** (틸 `.badge-openrouter`) | 서버가 `source == "openrouter"` 항목을 OpenRouter 무료 모델로 즉시 자동 답변 |
| `openrouter_auto_enabled: false` | **OpenRouter 수동 도우미** (회색) | 키 미설정. OpenRouter 대기 항목에 `OpenRouter(무료) 응답 도우미` 박스가 나타납니다 |

`/health.meeting_speakers`(기본 `["pickle", "gemini"]`)도 읽어 회의 순서 안내와 placeholder 를 서버 설정에 맞게 바꿉니다.
`/health` 요청이 실패하면 배지만 숨기고 앱 화면은 정상 동작합니다.

## 화면 구성

### 탭 1 · 비서실 지시
- **대상 선택**(메타 뮤즈 / 피클AI / 쿠키(ChatGPT) / 제미나이(Gemini) / Groq(초고속) / OpenRouter(무료)) → **1회 질문** 전송(`meeting_turns: 1`, `target: web|pickle|cookie|gemini|groq|openrouter`).
  `target=gemini/groq/openrouter` 는 해당 키가 설정돼 있으면 서버가 즉시 답합니다.
- **25초마다** 새 답변을 폴링합니다(탭이 보일 때만). "지금 확인" 버튼으로 즉시 확인 가능.
- 답변 카드가 화면에 표시되면 **즉시 `POST /api/muse-chat/ack`** 로 확인 처리하고 "확인됨" 칩을 붙입니다.
  (대기 중인 항목은 아직 답변을 못 봤으므로 ack 하지 않습니다.)

### 탭 2 · 에이전트 채팅방
- **28초마다** `GET /api/agent-chat/feed` 로 피드를 동기화합니다(탭이 보일 때만).
- 말풍선 5인 구분:

| 화자 | 위치 · 색 | 아바타 | 말풍선 |
| --- | --- | --- | --- |
| 나 | 오른쪽 · 노랑 `#FEE500` | 없음 | `.bubble-me` |
| 메타 뮤즈 (`source: web / agent-room`) | 왼쪽 · 연보라 | "뮤" | `.bubble-muse` |
| 피클AI (`source: pickle`) | 왼쪽 · 민트 | "피" | `.bubble-pickle` |
| 쿠키(ChatGPT) (`source: cookie`) | 왼쪽 · 오렌지 `#FFE9D2` | "쿠" | `.bubble-cookie` |
| 제미나이(Gemini) (`source: gemini`) | 왼쪽 · 연인디고 `#E3E9FF` | "제" | `.bubble-gemini` |
| Groq(초고속) (`source: groq`) | 왼쪽 · 연코랄 `#FFE7E0` | "G" | `.bubble-groq` |
| OpenRouter(무료) (`source: openrouter`) | 왼쪽 · 연틸 `#DDF3F0` | "O" | `.bubble-openrouter` |

- 메시지 본문의 머리말 `[자동 회의 n/max] 주제: ...` 와 `[자동 회의 N턴 · 1시간|1일|무제한] 주제: ...` 을 파싱(`parseMeetingMessage` / `parseMeetingHeader`)해 떼고 **주제·지시 원문만** 깔끔하게 표시합니다.
- 진행 중인 회의가 하나라도 있으면 채팅 탭 상단에 **`회의 중단` 배너**가 항상 보이고(4·6·8턴 포함 모든 모드), 누르면 확인 후 `POST /api/muse-chat/stop-meeting` 으로 대기 턴과 자동 연쇄를 멈춥니다.
- **2턴 이후 중계문**은 노란 말풍선 대신 가운데 한 줄 배지로 접어 표시합니다(펼치기 없음):
  `회의 2/4 · 제미나이(Gemini)에게 전달 중` → 답변이 오면 `회의 2/4 · 제미나이(Gemini)에게 전달 완료`.
- 메시지마다 `회의 n/N` 배지가 붙고, 대기 중인 항목이 있으면 입력창 위 상태줄에
  **"다음 답변을 기다려요"** 가 표시됩니다(대기 중인 것이 피클 최종 내용정리뿐이면 **"피클이 최종 내용을 정리하는 중..."**).
- 화면에 표시된 완료 항목은 자동으로 ack 합니다(정리로 숨긴 항목은 제외).

#### 입력창 위 조작
- **`1회 질문` / `자동 회의` 토글** — 선택은 `sessionStorage` 에 저장됩니다.
- 자동 회의를 켜면 **`4턴` / `6턴` / `8턴` + `1시간` / `1일` / `무제한` 알약 버튼**(총 6개, 기본 `4턴`)이 나타나고,
  `4·6·8턴`은 `{meeting_turns: 4|6|8, meeting_mode: "turns"}`, `1시간·1일·무제한`은 `{meeting_turns: 1, meeting_mode: "1h"|"1d"|"unlimited"}`으로 전송합니다. 선택은 `sessionStorage`(`aiOffice.chatTurns`, `aiOffice.chatMeetingMode`)에 저장되고,
  안내 문구와 입력창 placeholder 도 턴 수에 맞춰 바뀝니다.
  - 기본 순환(피클 ↔ 제미나이): 4턴 `4턴 회의 주제를 적어 주세요 (피클AI가 먼저 시작해요)` /
    `4턴 자동 회의 · 피클AI → 제미나이(Gemini) → 피클AI → 제미나이(Gemini) 순서로 이어서 답해요. 회의 중에는 새 안건을 만들지 않아요.`
  - 자동 응답이 켜져 있으면 ` 제미나이(Gemini)는 서버가 자동으로 답해요.`, 꺼져 있으면 ` 제미나이(Gemini) 차례는 수동 도우미로 답해요.` 가 붙습니다.
  - 발화자는 `/health.meeting_speakers` 값을 따릅니다(서버 기본 `pickle → gemini` 2자 순환, `AUTO_MEETING_SPEAKERS=pickle,gemini,groq,openrouter` 설정 시 4자 순환 — 4턴=1바퀴).
- 1회 질문 모드에서는 대상 알약(메타 뮤즈 / 피클AI / 쿠키(ChatGPT) / 제미나이(Gemini) / Groq(초고속) / OpenRouter(무료))으로 `target`(`web` / `pickle` / `cookie` / `gemini` / `groq` / `openrouter`)을 고릅니다.
  자동 회의의 첫 턴은 항상 서버 순환의 첫 발화자(`pickle`, 기본)라 대상 선택이 숨겨집니다.

#### 정리 · 되돌리기 (화면에서만)
- **정리**: 지금 화면에 있는 메시지를 이 화면에서만 접습니다(서버 데이터는 그대로). 이후 새 메시지는 계속 표시됩니다.
- **되돌리기**: 접었던 메시지를 다시 보여 줍니다. 선택 상태는 `sessionStorage` 에만 저장됩니다.

#### 피클 최종 내용정리 카드 + 텍스트 복사 (서버 v1.5.0)
- 서버가 회의 종료(마지막 턴 완료·`1h`/`1d` 만료·`회의 중단`) 시 자동으로 넣는 피클 요약 항목(`is_summary: true`, `summary_of_meeting_id`, `meeting_end_reason`)을 **그 회의의 마지막 턴 바로 뒤**에 연결해 표시합니다(회의 턴이 화면에 없고 요약만 보이면 그 자리에 단독으로 표시).
- **완료된 요약**: 민트색 테두리로 강조된 **`피클 최종 내용정리` 카드**(`.summary-card`)로 표시합니다. 머리줄 오른쪽에 큰 **`정리 복사`** 버튼이 있고, 본문은 8줄 높이(줄 경계에서 깔끔하게 잘림)의 내부 스크롤 영역입니다.
- **정리 중(pending)**: 버튼 없이 은은한 배지 **`피클이 최종 내용을 정리하는 중...`**(`.summary-pending`, 점 3개 애니메이션)만 보입니다.
- **v1.5.0 이전에 끝난 회의**(요약 항목 없음): 깨지지 않고 그대로 표시되며 `전체 복사` 버튼만 붙습니다.
- **`정리 복사`**: 요약 본문을 `■ 피클 최종 내용정리 · {주제}` + 구분선 + 본문 형태의 평문으로 복사합니다(1.8초 동안 **`복사됨!`**).
- **`전체 복사`**(모든 회의 블록 끝): 그 회의의 주제·방식·상태·시작/종료 시각, 턴별 발화자·시각·지시·답변, 피클 최종 내용정리(있으면)를 시간순 평문으로 복사합니다(구분선 `════` / `───`).
- **`전체 대화 복사`**(채팅 상단 도구줄, `#chat-copy-all`): 화면에 보이는 전체 대화(모든 회의 + 1회 질문 + 요약, 정리로 숨긴 항목 제외)를 시간순 평문 한 덩어리로 복사합니다.
- 복사는 `navigator.clipboard.writeText()` 를 먼저 쓰고 실패하면 `[textarea]` + `document.execCommand('copy')` 로 대체합니다. 실패 시 토스트로 안내합니다.
- 요약 항목은 `meeting_id` 가 `null` 이므로 비서실 지시 탭(일회성 카드 목록)에는 표시되지 않습니다.

#### 수동 중계 AI 응답 도우미 — 쿠키(ChatGPT) · (자동 응답 꺼짐일 때) 제미나이(Gemini)·Groq·OpenRouter
쿠키는 `cookie` 항목이 `pending` 상태로 보일 때, 제미나이·Groq·OpenRouter 는 `/health.gemini_auto_enabled` · `groq_auto_enabled` · `openrouter_auto_enabled` 가 각각 `false` 일 때 그 말풍선 아래(지시 탭에서는 카드 안)에 **응답 도우미** 박스가 나타납니다(쿠키=오렌지색, 제미나이=인디고색, Groq=코랄색, OpenRouter=틸색).
자동 응답이 켜져 있으면 해당 대기 항목은 수동 도우미 대신 "자동으로 답변을 준비하고 있어요" 로 표시됩니다.

- **`질문 복사`**: 해당 턴의 `message`(회의 턴이면 `[자동 회의 n/max] 주제`와 직전 답변 맥락 포함)를 클립보드로 복사하고 버튼이 **`복사됨!`** 으로 바뀝니다(2.2초 뒤 복귀, 실패 시 토스트 안내).
- **`질문 내용 보기`**: 복사될 질문 원문을 접었다 펼쳐 미리 봅니다.
- **답변 입력창 + `쿠키 답변 전송` / `제미나이 답변 전송` / `Groq 답변 전송` / `OpenRouter 답변 전송`**: 각각 해당 AI 답변을 붙여 넣고 누르면 `POST /api/muse-chat/reply`
  (`{"id": item.id, "reply": text}`)로 보내고, 성공하면 피드를 즉시 새로고침합니다(회의면 다음 턴 생성, 자동 종료면 종료).
- 빈 문자열은 전송하지 않고 입력창 아래에 오류를 표시하며, 전송 중에는 버튼이 **`전송 중…`** 으로 비활성화되어 중복 전송을 막습니다.
  실패(429·5xx 등) 시 입력한 답변을 유지한 채 오류 메시지를 보여 줍니다.
- 입력 중인 답변은 항목 id 별로 저장해 두어 **25·28초 폴링으로 화면이 다시 그려져도 유지**됩니다. (`Ctrl/⌘+Enter` 로도 전송)

## 로컬 미리보기

```bash
cd ai-office-web
python3 -m http.server 8000
# http://localhost:8000 접속
```

- 로컬에서도 실제 로그인/릴레이를 쓰려면 `config.js` 의 `RELAY_BASE_URL` 을 로컬(또는 Render) 릴레이 주소로,
  Google OAuth 승인된 JavaScript 원본 · Render `ALLOWED_ORIGINS` 에 `http://localhost:8000` 을 추가하세요.
- `file://` 로 열면 GIS 로그인·CORS 가 동작하지 않으니 간단한 HTTP 서버로 여세요.

## API 호출 요약

| 화면 | 호출 |
| --- | --- |
| 로그인 | `POST /api/auth/google` `{credential}` → `{session_token, email, expires_in: 86400}` |
| 상태 배지·회의 순환 | `GET /health` → `{gemini_auto_enabled, groq_auto_enabled, openrouter_auto_enabled, gemini_model, meeting_speakers, ...}` (1분 캐시, 인증 불필요) |
| 지시/질문 전송 | `POST /api/muse-chat/send` `{message, meeting_turns, meeting_mode?, target?}` |
| 회의 중단 | `POST /api/muse-chat/stop-meeting` `{meeting_id}` (Google 로그인 Bearer 세션) |
| 피드 동기화(두 탭 공통) | `GET /api/agent-chat/feed?limit=200` — 항목에 `is_summary`, `summary_of_meeting_id`, `meeting_end_reason`, `target_speaker`(v1.5.0) 포함 |
| 화면 표시 ack | `POST /api/muse-chat/ack` `{ids: [...]}` |
| 수동 중계 AI 답변 전송(쿠키·제미나이 자동 OFF) | `POST /api/muse-chat/reply` `{id: item.id, reply: text}` |

모든 인증 API 요청에는 `Authorization: Bearer <session_token>` 헤더가 붙습니다. `429` 를 받으면 `Retry-After` 안내 토스트를 보여 줍니다.

## 검증 결과 (390px 헤드리스 Chrome E2E)

mock 릴레이(390×844 뷰포트, chrome-headless-shell 159)로 제미나이 자동 응답 ON/OFF 두 경우를 확인했습니다.

**자동 응답 ON (`gemini_auto_enabled: true`)**
- 비서실 지시·채팅방 동기화 줄 배지: `제미나이 자동 응답 ON` (`.auto-badge.is-on`), 390px 가로 넘침 0
- `target=gemini` 대기 카드/말풍선: "제미나이(Gemini)가 자동으로 답변을 준비하고 있어요", 수동 도우미 0개
- 자동 회의 안내: placeholder `4턴 회의 주제를 적어 주세요 (피클AI가 먼저 시작해요)`,
  hint `4턴 자동 회의 · 피클AI → 제미나이(Gemini) → 피클AI → 제미나이(Gemini) … 제미나이(Gemini)는 서버가 자동으로 답해요.`
- 4·6·8턴 알약, 1회 질문 대상 알약(메타 뮤즈 / 피클AI / 쿠키(ChatGPT) / 제미나이(Gemini)) 유지
- 회의 전송 payload `{message, meeting_turns: 4}`, 페이지 JS 오류 0

**자동 응답 OFF (`gemini_auto_enabled: false`)**
- 배지 `수동 도우미` (`.auto-badge.is-off`)
- 제미나이 대기 카드·말풍선에 기존 `제미나이(Gemini) 응답 도우미` 박스 표시
- 자동 회의 안내에 `제미나이(Gemini) 차례는 수동 도우미로 답해요.` 표시
- 대상 알약 4종 유지, 390px 가로 넘침 0, 페이지 JS 오류 0

이전 단계에서 확인한 로그인 게이트(GIS mock·sessionStorage 전용·401 자동 로그아웃), 표시 즉시 ack,
정리·되돌리기, 말풍선 색(나 `#FEE500` / 뮤즈 연보라 / 피클 민트 / 쿠키 오렌지 / 제미나이 인디고), 폴링 주기(25초/28초)는 그대로 유지됩니다.

### 피클 최종 내용정리 · 전체 복사 (2026-12-22, 서버 v1.5.0)

390×844 mock 릴레이 E2E(완료 요약 카드 / 정리 중 배지 / v1.5.0 이전 회의 / 시간 만료 회의 / 1회 질문)로 확인:
- 완료 요약 카드(`.summary-card[data-summary-of]`)가 해당 회의 마지막 턴 뒤에 표시되고, 머리줄에 **`피클 최종 내용정리`** + **`정리 복사`** 버튼, `주제:` 줄, 내부 스크롤 본문(8줄 경계 절단)이 보임. 390px 뷰포트 안에 카드가 완전히 들어옴(가로 넘침 0, `scrollWidth == 390`, JS 오류 0).
- 정리 중 요약은 버튼 없는 배지 **`피클이 최종 내용을 정리하는 중...`**, 요약 없는 회의는 카드/배지 없이 `전체 복사` 버튼만 표시.
- `정리 복사` → 클립보드/시스템 클립보드에 `■ 피클 최종 내용정리 · 주제` + 구분선 + 본문, 버튼 **`복사됨!`** → 1.8초 뒤 원복, 토스트 표시.
- 회의별 `전체 복사` 5개 회의: 주제·방식·상태(완료/시간 만료/최종 내용정리 포함/최종 내용정리 중/진행 중/중단됨)·시작~종료 시각·턴별 발화자·지시·답변·요약까지 시간순으로 복사됨.
- `전체 대화 복사`: `AI 비서실 전체 대화` 머리말 + 레거시→공과금→4턴→1회 질문→1시간→2턴 회의 순서, 각 회의 끝에 요약(있으면), v1.5.0 이전 회의는 요약 없이 `■ 자동 회의 끝`.
- `navigator.clipboard.writeText` 가 거부되는 상황에서 `textarea + execCommand('copy')` 대체 경로로 세 버튼 모두 같은 텍스트가 복사됨.
- 비서실 지시 탭에는 요약 항목이 카드로 새지 않음(1회 질문 카드 1개만).
- 스크린샷: `downloads/ai-office-web-summary-copy-390.png`, `downloads/ai-office-web-full-copy-390.png` (추가: `-summary-pending-390.png`, `-office-no-summary-390.png`).

### Groq · OpenRouter 추가 (2026-12-21)

- 대상 알약 6종(비서실 지시·채팅방 1회 질문 각각)과 `.auto-badge` 3종(제미나이·Groq·OpenRouter)을 추가했습니다.
- 이 컨테이너에는 브라우저 바이너리(node·chrome-headless-shell)가 없어 헤드리스 Chrome 재실행은 못 했습니다.
  대신 QuickJS 로 `app.js` 문법·로직(발화자 이름·아바타·`/health` 배지 3종 on/off·수동 도우미 판정·회의/1회 질문 안내 문구)을 검증하고,
  `index.html` 태그 균형·`app.js` 가 참조하는 모든 id 존재·CSS 클래스/중괄호를 정적 검사했습니다.
  390px 대응은 `.auto-badges` 의 `flex-wrap: wrap`, `.chat-toolbar` 의 `flex-wrap: wrap`, `.sync-row` 의 ≤420px `flex-wrap: wrap` 로 처리했습니다.
