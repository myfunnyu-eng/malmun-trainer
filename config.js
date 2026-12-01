// 클라우드 저장 설정. 비워 두면 기록은 이 브라우저에만 저장돼요.
// Firebase 웹 설정값은 공개용이라 여기에 적어도 안전해요.
// (데이터는 Firestore 보안 규칙으로 로그인한 본인만 읽고 쓸 수 있게 막혀 있어요.)
window.APP_CONFIG = {
  firebase: {
    apiKey: 'AIzaSyDOZU5FKWwVo5EjnjfntkFY1-Gj5Dmw8Ho',
    authDomain: 'malmun-trainer.firebaseapp.com',
    projectId: 'malmun-trainer',
    storageBucket: 'malmun-trainer.firebasestorage.app',
    messagingSenderId: '771722643928',
    appId: '1:771722643928:web:bfadf1091d5d3e778b4aad'
  }
};
