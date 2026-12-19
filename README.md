# ai-office-web — AI 비서실 웹 대시보드 (Public · GitHub Pages)

피클AI · 메타 뮤즈 · 쿠키(ChatGPT) · 제미나이(Gemini)와 같은 화면에서 지시하고, 자동 회의(4·6·8턴, 뮤즈 → 피클 → 쿠키 → 제미나이 4자 순환)를 이어 가는 **정적 웹 대시보드**입니다.
빌드 도구 없이 `index.html` · `app.js` · `styles.css` · `config.js` 만으로 동작하며 GitHub Pages 에 그대로 올리면 됩니다.

> 🔒 **프런트엔드에는 비밀값이 없습니다.** `config.js` 에는 공개값인 `GOOGLE_CLIENT_ID` 와 `RELAY_BASE_URL` 만 들어 있습니다.
> `RELAY_SHARED_KEY` · `SESSION_SECRET` 등은 절대 이 저장소(공개)에 넣지 마세요.

## 파일 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 로그인 게이트 + 두 개의 탭(비서실 지시 / 에이전트 채팅방) |
| `styles.css` | 모바일 우선(390px 기준) 반응형 스타일, 발화자별 말풍선 색(나·뮤즈·피클·쿠키·제미나이) |
| `app.js` | GIS 로그인, 세션 토큰(sessionStorage), API 호출/폴링, 말풍선 렌더링 |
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

## 화면 구성

### 탭 1 · 비서실 지시
- **대상 선택**(메타 뮤즈 / 피클AI / 쿠키(ChatGPT) / 제미나이(Gemini)) → **1회 질문** 전송(`meeting_turns: 1`, `target: web|pickle|cookie|gemini`).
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

- 메시지 본문의 머리말 `[자동 회의 n/max] 주제: ...` 은 떼고 **주제·지시 원문만** 깔끔하게 표시합니다.
- **2턴 이후 중계문**은 노란 말풍선 대신 가운데 한 줄 배지로 접어 표시합니다(펼치기 없음):
  `회의 2/4 · 피클AI에게 전달 중` → 답변이 오면 `회의 2/4 · 피클AI에게 전달 완료`.
- 메시지마다 `회의 n/N` 배지가 붙고, 대기 중인 항목이 있으면 입력창 위 상태줄에
  **"다음 답변을 기다려요"** 가 표시됩니다.
- 화면에 표시된 완료 항목은 자동으로 ack 합니다(정리로 숨긴 항목은 제외).

#### 입력창 위 조작
- **`1회 질문` / `자동 회의` 토글** — 선택은 `sessionStorage` 에 저장됩니다.
- 자동 회의를 켜면 **`4턴` / `6턴` / `8턴` 알약 버튼**(기본 `4턴`)이 나타나고,
  고른 값을 `meeting_turns` 로 전송합니다. 선택은 `sessionStorage` 에 저장되고,
  안내 문구와 입력창 placeholder 도 턴 수에 맞춰 바뀝니다.
  - 예) 4턴: `4턴 회의 주제를 적어 주세요 (메타 뮤즈가 먼저 시작해요)` / `4턴 자동 회의 · 메타 뮤즈 → 피클AI → 쿠키(ChatGPT) → 제미나이(Gemini) 순서로 이어서 답해요.`
  - 발화자는 `메타 뮤즈 → 피클AI → 쿠키(ChatGPT) → 제미나이(Gemini)` 4자 순환입니다(4턴=1바퀴, 6턴: 뮤즈 → 피클 → 쿠키 → 제미나이 → 뮤즈 → 피클, 8턴=2바퀴).
- 1회 질문 모드에서는 대상 알약(메타 뮤즈 / 피클AI / 쿠키(ChatGPT) / 제미나이(Gemini))으로 `target`(`web` / `pickle` / `cookie` / `gemini`)을 고릅니다.
  자동 회의의 첫 턴은 항상 메타 뮤즈(`source: agent-room`)라 대상 선택이 숨겨집니다.

#### 정리 · 되돌리기 (화면에서만)
- **정리**: 지금 화면에 있는 메시지를 이 화면에서만 접습니다(서버 데이터는 그대로). 이후 새 메시지는 계속 표시됩니다.
- **되돌리기**: 접었던 메시지를 다시 보여 줍니다. 선택 상태는 `sessionStorage` 에만 저장됩니다.

#### 수동 중계 AI 응답 도우미 — 쿠키(ChatGPT) · 제미나이(Gemini)
ChatGPT Plus 와 Gemini 일반 웹/앱 채팅은 `X-API-Key` 외부 연동을 붙일 수 없으므로, **`cookie` 또는 `gemini` 항목이 `pending` 상태로 보일 때** 그 말풍선 아래(지시 탭에서는 카드 안)에 같은 구조의 **응답 도우미** 박스가 나타납니다(쿠키=오렌지색, 제미나이=인디고색 `--gemini` 계열).

- **`질문 복사`**: 해당 턴의 `message`(회의 턴이면 `[자동 회의 n/max] 주제`와 직전 답변 맥락 포함)를 클립보드로 복사하고 버튼이 **`복사됨!`** 으로 바뀝니다(2.2초 뒤 복귀, 실패 시 토스트 안내).
- **`질문 내용 보기`**: 복사될 질문 원문을 접었다 펼쳐 미리 봅니다.
- **답변 입력창 + `쿠키 답변 전송` / `제미나이 답변 전송`**: 각각 ChatGPT 또는 Gemini 답변을 붙여 넣고 누르면 `POST /api/muse-chat/reply`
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
| 지시/질문 전송 | `POST /api/muse-chat/send` `{message, meeting_turns, target?}` |
| 피드 동기화(두 탭 공통) | `GET /api/agent-chat/feed?limit=200` |
| 화면 표시 ack | `POST /api/muse-chat/ack` `{ids: [...]}` |
| 수동 중계 AI 답변 전송(쿠키·제미나이) | `POST /api/muse-chat/reply` `{id: item.id, reply: text}` |

모든 인증 API 요청에는 `Authorization: Bearer <session_token>` 헤더가 붙습니다. `429` 를 받으면 `Retry-After` 안내 토스트를 보여 줍니다.

## 검증 결과 (390px 헤드리스 Chrome E2E)

실제 `ai-office-relay` 로컬 서버 + mock Google GIS 로 390×844 뷰포트에서 22개 항목을 확인했습니다(2자 회의 시점).

- 플레이스홀더 `config.js` → 설정 안내 표시, GIS 미호출
- 로그인 전 앱 화면 숨김 → Google 로그인(mock) → 세션 토큰이 `sessionStorage` 에만 저장(`localStorage` 0건)
- 비서실 지시: 대상 선택 → 전송 본문 `{message, meeting_turns:1, target}` → 답변 카드 → 표시 즉시 ack("확인됨")
- 채팅방: `1회 질문`/`자동 회의` 토글, 4·6·8턴 알약(기본 4턴), `sessionStorage` 저장, placeholder·안내 문구 변경
- 자동 회의 4턴: 뮤즈 → 피클 → 뮤즈 → 피클, `turns_left == 0` 자동 종료, 머리말 제거, 2턴 뒤 중계문은 가운데 한 줄 배지, 메시지마다 `회의 n/N`
- 말풍선 색: 나 `rgb(254,229,0)` = `#FEE500` / 뮤즈 연보라 `rgb(237,230,255)` / 피클 민트 `rgb(221,247,234)`
- 정리·되돌리기(화면에서만), 401 응답 시 자동 로그아웃, 로그아웃 버튼
- 390px 가로 넘침 없음(로그인·지시·채팅 모든 화면), 페이지 JS 오류 없음
- 폴링: 비서실 지시 약 25초, 에이전트 채팅방 약 28초에 실제 피드 요청 발생(가짜 시계로 측정)

3자 회의 확장(쿠키 추가) 후에는 `쿠키(ChatGPT)` 대상 알약(지시 탭·1회 질문), 오렌지 계열 말풍선(`.bubble-cookie`)·아바타("쿠")·칩(`.chip-cookie`),
`메타 뮤즈 → 피클AI → 쿠키(ChatGPT)` 순환 안내 문구를 확인했습니다.

4자 회의 확장(제미나이 추가) 후에는 `제미나이(Gemini)` 대상 알약(`data-target="gemini"` · `data-chat-target="gemini"`), 인디고 계열 말풍선(`.bubble-gemini`)·아바타("제")·칩(`.chip-gemini`),
`메타 뮤즈 → 피클AI → 쿠키(ChatGPT) → 제미나이(Gemini)` 4자 순환(4턴=1바퀴, 8턴=2바퀴), 쿠키·제미나이 응답 도우미 박스(질문 복사·답변 전송·폴링 재렌더 시 초안 유지), 390px 가로 넘침 없음을 mock relay 390px E2E 로 확인했습니다.
