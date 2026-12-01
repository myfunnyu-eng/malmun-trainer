# 말문 트레이너 — Claude 작업 안내

사용자는 개발자가 아니에요. 수정 요청을 받으면 Claude가 코드 수정 → 빌드 → 커밋 → 배포까지 알아서 하고,
결과를 쉬운 한국어로 알려 주세요.

## 배포 방식
- 저장소: https://github.com/myfunnyu-eng/malmun-trainer
- 사이트: https://myfunnyu-eng.github.io/malmun-trainer/
- GitHub Pages가 `main` 브랜치 루트에서 바로 배포해요 (빌드 서버 없음, `.nojekyll` 유지).
  `main`에 push하면 1~2분 뒤 사이트에 반영돼요.
- 배포 확인: `curl -s https://myfunnyu-eng.github.io/malmun-trainer/` 로 바뀐 내용이 보이는지 확인.

## 수정 절차
1. `src/app.jsx`를 고쳤다면 반드시 `node build.js`로 `app.js`를 다시 만들어요
   (`typescript` 패키지가 필요: 없으면 `npm i --no-save typescript`). `app.js`를 직접 고치지 마세요.
2. 커리큘럼(스테이지 대본·단어)은 `index.html`의 `<script type="application/json" id="stage-content">` 안에 있어요.
3. `sw.js`는 같은 출처 파일을 네트워크 우선으로 받아서, 보통은 캐시 버전(`CACHE`)을 올리지 않아도 돼요.
   서비스워커 자체 동작을 바꿀 때만 `malmun-vN` 숫자를 올려요.
4. `config.js`의 Firebase 웹 설정값은 공개용이라 커밋해도 돼요. 서비스 계정 키 같은 비밀값은 절대 커밋하지 마세요.
5. `firebase/firestore.rules`를 바꿨다면, 사용자가 Firebase 콘솔(Firestore → 규칙)에 붙여 넣어야 적용된다고 안내해요.

## Windows 참고
- 작업 폴더 경로가 길어서 clone할 때 `git -c core.longpaths=true clone ...` 을 써요.
- GitHub 로그인은 Git Credential Manager에 저장돼 있어요 (계정 myfunnyu-eng).
