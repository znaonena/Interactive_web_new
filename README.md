# 인터랙티브 카메라 예제

Vite + TypeScript로 만든 방명록과 인터랙티브 카메라 예제입니다. 사이트 첫 화면에서 방명록을 열 수 있습니다. **Snow**, **고무 인간**, **MineCraft**, **Face Clock**, **FACE**, **Donut Drop**, **실루엣 그리드** 예제는 각각 `/snow.html`, `/rubber.html`, `/minecraft.html`, `/clock.html`, `/face.html`, `/donut.html`, `/silhouette.html`에서 실행할 수 있습니다. 각 예제의 상단 링크에서 실루엣 그리드를 열 수 있습니다.

## 실행

```bash
npm install
npm run dev
```

브라우저에서 터미널에 표시된 로컬 주소를 열면 방명록이 나옵니다. 카메라를 체험하려면 **카메라 예제**를 선택한 뒤 **카메라 시작**을 누르세요. 실루엣 그리드는 페이지를 열면 카메라 권한을 요청합니다. 카메라 권한은 `localhost` 또는 HTTPS 환경에서 사용할 수 있습니다.

## 방명록 연결 및 배포

사이트 첫 화면에서 로그인 없이 이름 또는 별명(최대 30자)과 메모(최대 300자)를 남길 수 있습니다. 메모는 최신순으로 표시되며, **이전 방명록 더 보기**로 앞선 글을 볼 수 있습니다. 웹사이트는 GitHub Pages에 배포하고, 저장과 실시간 동기화는 브라우저에서 Supabase에 직접 연결해 처리합니다.

### 1. Supabase에서 테이블 만들기

1. 생성해 둔 프로젝트를 [Supabase 대시보드](https://supabase.com/dashboard)에서 엽니다.
2. 왼쪽 메뉴에서 **SQL Editor → New query**를 엽니다.
3. [supabase/guestbook.sql](supabase/guestbook.sql) 파일 전체를 붙여 넣고 **Run**을 눌러 실행합니다.
4. **Table Editor**에서 `guestbook_entries`가 생성됐는지 확인합니다. SQL이 테이블과 RLS 정책을 만들고 Realtime에 등록합니다. 방문자는 읽기와 추가만 할 수 있습니다. 테스트 메모를 지울 때는 관리자가 **Table Editor**에서 해당 행을 삭제하면 됩니다.

### 2. 프로젝트 주소와 공개 키 입력하기

1. 같은 프로젝트에서 **Connect**를 눌러 **Project URL**과 **Publishable key**를 복사합니다. 공개 키는 **Settings → API Keys**에서도 찾을 수 있습니다.
2. [public/guestbook-config.json](public/guestbook-config.json)의 빈 문자열 두 곳을 실제 값으로 바꿉니다.

   ```json
   {
     "supabaseUrl": "https://YOUR_PROJECT_REF.supabase.co",
     "supabasePublishableKey": "sb_publishable_YOUR_KEY"
   }
   ```

   이 파일은 사이트 방문자에게 공개됩니다. `sb_publishable_`로 시작하는 공개용 키만 사용하세요. [Supabase API 키 문서](https://supabase.com/docs/guides/getting-started/api-keys)

### 3. 배포 전에 두 탭에서 확인하기

```bash
npm ci
npm run dev
```

1. 브라우저 탭 두 개에서 터미널에 표시된 주소를 엽니다.
2. 첫 탭에서 이름과 메모를 입력하고 **작성하기**를 누릅니다. 두 탭에 메모가 한 장씩 붙는지 확인합니다.
3. 새로고침해도 메모가 보이고, Supabase **Table Editor → guestbook_entries**에도 행이 생겼는지 확인합니다.

### 4. 기존 GitHub Pages 방식으로 배포하기

GitHub 저장소의 **Settings → Pages → Build and deployment**에서 사용 중인 게시 방식을 확인합니다. [GitHub Pages 게시 소스 문서](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

- 작업 폴더와 GitHub 저장소 작업 사본이 다르면 `index.html`, `snow.html`, `guestbook.html`, `src/guestbook.*`, `src/snow.ts`, `src/style.css`, `src/clock.ts`, `src/donut.ts`, `src/face.ts`, `src/minecraft.ts`, `src/rubber.ts`, `public/guestbook-config.json`, `public/licenses/Nanum-Pen-Script-OFL.txt`, `supabase/guestbook.sql`, `vite.config.ts`, `package.json`, `package-lock.json`, `README.md`를 같은 위치에 반영합니다.
- **GitHub Actions**를 사용 중이면 변경한 프로젝트 파일과 `package-lock.json`, 공개 값을 채운 `public/guestbook-config.json`을 소스 저장소에 올리고 기존 배포 워크플로를 실행합니다. 워크플로의 Node.js는 22.12 이상을 사용합니다. 사이트 주소가 `https://계정.github.io/저장소이름/`이면 빌드 단계에서 `SITE_BASE_PATH`를 `/저장소이름/`으로 지정하거나 기존의 동일한 Vite base 설정을 사용합니다.
- **Deploy from a branch**를 사용 중이면 아래 예시 중 해당하는 명령으로 빌드한 뒤 `dist` **안의 파일들**을 Pages에 지정된 브랜치와 폴더에 올립니다. `.nojekyll`도 함께 올리면 빌드된 파일을 그대로 게시할 수 있습니다.

  ```bash
  # 사이트 주소가 https://계정.github.io/저장소이름/ 인 경우
  SITE_BASE_PATH=/저장소이름/ npm run build

  # 사이트가 도메인 루트에 게시되는 경우
  npm run build

  # 위에서 해당하는 빌드 명령을 한 번 실행한 후
  touch dist/.nojekyll
  ```

배포가 끝나면 실제 사이트에서도 3단계의 두 탭 테스트를 반복합니다. `Supabase 프로젝트 주소와 공개 키가 필요해요`가 뜨면 배포된 `index.html` 옆의 `guestbook-config.json`에 2단계의 두 값이 반영됐는지 확인합니다. `방명록 연결 설정을 확인해 주세요`가 뜨면 동일한 파일의 형식과 공개 키 종류를 확인합니다. 글이 저장되는데 다른 탭에 바로 나타나지 않으면 Supabase **Database → Publications → supabase_realtime**에 `guestbook_entries`가 포함되어 있는지 확인합니다. [Vite 정적 배포 문서](https://vite.dev/guide/static-deploy.html), [Supabase Realtime 문서](https://supabase.com/docs/guides/realtime/postgres-changes)

## CD 플레이어와 Spotify 연결

방명록 상단의 **CD 플레이어**를 누르고 Spotify에 로그인하면 이 브라우저에서 내 플레이리스트를 골라 재생할 수 있습니다.

1. [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)에서 앱을 만들고 **Web API**와 **Web Playback SDK**를 선택합니다.
2. 앱 설정의 **Redirect URIs**에 `https://znaonena.github.io/Interactive_web_new/`를 추가합니다. 로컬에서도 사용하려면 `http://127.0.0.1:5173/`도 등록하고 같은 주소에서 방명록을 엽니다. Vite가 다른 포트를 사용하면 등록한 주소의 포트도 맞춰 주세요. [Spotify Redirect URI 안내](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri)
3. 앱 설정에 표시되는 공개용 **Client ID**를 [public/spotify-config.json](public/spotify-config.json)의 `clientId`에 넣고 다시 빌드해 게시합니다. GitHub Pages에서 PKCE 방식으로 로그인합니다. [Spotify PKCE 안내](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow)
4. 공개 페이지에서 CD 플레이어를 눌러 로그인하고, 목록을 선택한 뒤 **선택한 목록 재생**을 누릅니다. 브라우저 재생에는 Premium이 필요합니다. 새 개발 모드 앱은 앱 소유자의 Premium과 최대 5명의 허용 사용자가 적용됩니다. 다른 계정으로 시험할 때는 앱의 **Users Management**에 해당 계정을 추가합니다. [Spotify 개발 모드 안내](https://developer.spotify.com/documentation/web-api/concepts/quota-modes), [재생 SDK 안내](https://developer.spotify.com/documentation/web-playback-sdk/tutorials/getting-started)

## 고무 인간

얼굴 위에서 엄지와 검지로 Pinch 제스처를 취한 뒤 손을 이동하면 잡은 부분 주변만 부드러운 곡선으로 늘어납니다. 나머지 얼굴은 실시간 카메라 영상으로 제자리에 보이고, 손을 놓으면 변형된 부분이 탄성을 따라 돌아갑니다. 손가락이 얼굴을 가리는 현상을 줄이기 위해 Pinch 직전의 얼굴 영상을 잡은 지점 주변에만 사용합니다. 마우스나 터치로 얼굴을 드래그해 시험할 수도 있습니다. 얼굴과 손은 MediaPipe Face Landmarker 및 Hand Landmarker로 추적하며, 가능하면 Worker에서 인식합니다.

## Snow 조작

1. 검지로 떠다니는 구름을 찌르면 12초 동안 눈이 내립니다. 마우스나 터치로 구름을 눌러서도 시험할 수 있습니다.
2. 눈송이는 사람 분할 마스크의 윤곽과 충돌합니다. 중력, 약한 반발, 마찰을 적용해 잠시 쌓이거나 경사를 따라 미끄러집니다.
3. 눈이 내릴 때 입을 벌리면 입 주변 카메라 화면에 흐린 김이 생깁니다.
4. 검지를 움직이면 지나간 자리가 지워집니다. 마우스나 터치로 드래그해도 지울 수 있습니다. 김은 시간이 지나며 사라집니다.

## MineCraft 조작

카메라를 시작하면 중앙 조준점, 하트·허기 표시, 다이아몬드 검이 선택된 9칸 단축바, 3D 픽셀 검과 손이 영상 위에 표시됩니다. 화면을 클릭·터치하거나 스페이스바를 누르면 검이 조준점 쪽으로 휘둘러집니다. 조준점이 HumanSeg 사람 영역 안에 있으면 그 영역만 잠깐 빨갛게 빛나고 하트가 하나 줄어듭니다. 줄어든 하트는 5초마다 하나씩 회복됩니다. 사람 인식은 별도 Worker에서 실행하며, Worker를 사용할 수 없으면 메인 스레드로 전환합니다.

검의 16×16 원본 텍스처는 [Mojang Bedrock 샘플의 diamond_sword.png](https://github.com/Mojang/bedrock-samples/blob/main/resource_pack/textures/items/diamond_sword.png)를 사용합니다. 검 휘두름은 [공식 1인칭 애니메이션 정의](https://github.com/Mojang/bedrock-samples/blob/main/resource_pack/animations/player_firstperson.animation.json)의 사인 곡선 기반 움직임을 웹 화면 크기와 3D 카메라에 맞춰 재현했습니다. 게임 엔진의 렌더러와 애니메이션을 그대로 실행하는 것은 아니므로 버전별 게임 화면과 프레임 단위로 완전히 동일하지는 않습니다.

## Face Clock

`/clock.html`에서 카메라를 켜고 얼굴을 비추면 코를 중심으로 영문 ONE~TWELVE가 시계 방향으로 배치됩니다. 굴림체의 초록색 글자에 은은한 외부광선을 적용했고, 현재 기기 시간에 맞춰 회색 시침, 검정색 분침, 빨간색 초침이 움직입니다. 코에 놓이는 바늘 중심은 핑크색입니다. 얼굴 추적에는 로컬 Face Landmarker 모델을 사용합니다.

## FACE 타이포그래피

`/face.html`에서 카메라를 켜고 얼굴을 비추면 턱 아래에 흰색 굵은 고딕체 `FACE`가 나타납니다. 입을 벌리면 글자가 세로로 늘어나고 닫으면 돌아옵니다. 양쪽 눈을 깜빡이면 글자도 사라졌다 나타나며, 얼굴을 좌우로 기울이면 같은 방향으로 기울어집니다. 고개를 좌우로 돌리면 글자도 3D 축으로 같은 방향을 향합니다. 양쪽 입꼬리가 올라가면 `SMILE`, 고개를 좌우로 2초 이상 계속 흔들면 `NO`가 표시됩니다. `NO`는 흔들기를 멈춘 뒤 잠시 유지되고, 이후 표정에 따라 `SMILE` 또는 `FACE`로 돌아갑니다. 얼굴과 표정은 로컬 Face Landmarker 모델로 추적합니다.

## Donut Drop

`/donut.html`에서는 가운데가 뚫린 여러 색과 장식의 큰 도넛이 화면 위에서 천천히 떨어집니다. 몸이 도넛 구멍을 통과하면 사람 분할 마스크로 추정한 허리 위치에 도넛이 걸리고, 몸의 기울기를 따라 납작한 수평 튜브 모양으로 회전합니다. 뒤쪽 절반은 몸 뒤로 가려집니다. 허리에 걸린 도넛만 손끝으로 만질 수 있으며, 닿은 방향의 안쪽부터 조각이 사라집니다. 도넛을 모두 없애면 오른쪽에 완성한 도넛 그래픽과 개수가 쌓입니다. 허리에 걸린 뒤에는 마우스나 터치로도 조각을 떼어 볼 수 있습니다.

## 실루엣 그리드

`/silhouette.html`에서는 흑백 웹캠 영상이 화면 전체를 채웁니다. 화면 좌표에 고정된 시안색 기호 그리드를 사람 분할 마스크로 잘라 내므로, 사람이 움직이면 실루엣이 지나가는 곳에만 기호가 나타납니다. 화면에 보이는 머리, 몸통, 팔, 다리를 하나의 실루엣으로 처리하며, 카메라가 실행되면 별도의 조작 UI 없이 영상과 기호만 표시합니다.

`npm run build`로 배포 파일을 만듭니다. 카메라 영상과 인식 처리는 브라우저 안에서 이루어집니다. 모델은 `public/models`, MediaPipe 실행 파일은 `public/wasm`에 들어 있습니다.

빌드는 JavaScript/CSS를 축소하고, 압축 효과가 있는 파일에 `.br`와 `.gz`도 만듭니다. 배포 서버가 해당 파일을 `Content-Encoding: br` 또는 `gzip`으로 제공하도록 설정하면 다운로드 크기가 줄어듭니다. 원본 파일도 함께 남아 압축 응답을 지원하지 않는 환경에서 사용할 수 있습니다. 인식 모델은 카메라를 시작할 때 로드하며, 지원되는 브라우저에서는 Worker에서 실행합니다. Worker를 쓸 수 없는 브라우저는 낮은 빈도로 메인 스레드에서 처리합니다. 카메라 영상은 브라우저의 비디오 레이어에 표시하고, 별 눈송이와 낮은 해상도의 입김 레이어를 그 위에 합성합니다. 화면을 벗어나면 영상과 인식 처리를 일시 중단합니다.

카메라 권한, WebAssembly, Canvas를 사용할 수 있어야 합니다. 인앱 브라우저나 기기 정책이 카메라를 막는 경우에는 사용할 수 없습니다. 성능과 발열은 기기 및 브라우저에 따라 달라집니다.

사람 경계는 [MediaPipe Selfie Segmenter](https://developers.google.com/edge/mediapipe/solutions/vision/image_segmenter), 검지는 [Hand Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker), 입 벌림은 [Face Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker)를 사용합니다. 눈의 접촉은 2D 화면상 근사 물리 효과입니다.
