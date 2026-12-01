# 말문 트레이너 (영어회화 연습 앱)

쉐도잉 → A/B 역할극 → 스피드 챌린지 3단계로 영어 말문을 여는 모바일 웹앱(PWA)이에요.
안드로이드 **Chrome**에서 가장 잘 동작해요. (카카오톡 등 인앱 브라우저는 마이크가 막힐 수 있어요.)

## 파일 구조
| 파일 | 역할 |
|---|---|
| `index.html` | 앱 화면 틀 + **커리큘럼 데이터(JSON)** |
| `src/app.jsx` | 앱 원본 코드 (React) |
| `app.js` | `src/app.jsx`를 변환한 실행 파일 (`node build.js`로 생성) |
| `config.js` | Firebase(구글 로그인·클라우드 저장) 웹 설정값 |
| `sw.js`, `manifest.webmanifest`, `icons/` | 홈 화면 설치(PWA)용 |
| `firebase/firestore.rules` | 학습 기록 보안 규칙 (본인만 읽기/쓰기) |

## 새 스테이지 추가하기 (6~100단계)
`index.html`의 `<script type="application/json" id="stage-content">` 배열에 같은 형식의 객체를 추가하면,
로드맵·학습하기·단어장에 자동으로 나타나요. 코드는 고칠 필요 없어요.

```json
{ "id": 6, "title": "편의점에서 계산하기", "titleEn": "At the Convenience Store", "level": 1,
  "situation": "상황 설명", "roles": { "A": "점원", "B": "나" },
  "lines": [ { "speaker": "A", "en": "영어 문장", "ko": "한글 해석", "keys": ["핵심 표현"] } ],
  "vocab": [ { "word": "단어", "meaning": "뜻", "example": "예문", "exampleKo": "예문 해석" } ] }
```

## 학습 기록 저장
- 로그인 전: 이 브라우저의 LocalStorage에만 저장
- 구글 로그인 후: Firebase Firestore `progress/{사용자ID}` 문서에도 저장 (본인만 읽기/쓰기 가능)
