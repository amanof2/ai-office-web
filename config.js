// AI 비서실 웹 대시보드 공개 설정 (GitHub Pages)
// 비밀값(RELAY_SHARED_KEY, SESSION_SECRET 등)은 절대 여기에 넣지 마세요.
// 아래 두 값은 공개값(플레이스홀더)이니 배포 후 실제 값으로 바꿔 주세요.
window.AI_OFFICE_CONFIG = {
  // Google Cloud Console > OAuth 클라이언트 ID(웹 애플리케이션) — Render 의 GOOGLE_CLIENT_ID 와 같은 값
  GOOGLE_CLIENT_ID: "64382058904-mdn9s2vrj7r4nqffa2fpt2ob2mghpbro.apps.googleusercontent.com",
  // Render 에 배포한 ai-office-relay 주소 (끝에 / 없이)
  RELAY_BASE_URL: "https://ai-office-relay-pl7m.onrender.com",
};
