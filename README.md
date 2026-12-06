# lecture-board

교사 수업용 무한 화이트보드입니다. 블렌더, 애프터이펙트, 시네마4D 같은 실습 수업에서 선생님과 학생이 같은 보드를 보고 함께 그릴 수 있게 만들었습니다.

A classroom infinite whiteboard built on [Excalidraw](https://github.com/excalidraw/excalidraw) (MIT), with its own WebSocket sync, class join codes, and student edit or view-only modes. Made for in-person media classes (Blender, After Effects, Cinema 4D).

## 기능

소스에 실제로 구현된 내용만 정리했습니다.

- **수업 보드와 입장 코드.** 관리자 페이지(`/admin`)에서 수업을 만들고, 학생은 첫 화면에서 수업 코드와 이름만 입력해 들어갑니다. 계정은 필요 없습니다. 코드는 직접 정하거나 비워 두면 자동 생성됩니다.
- **학생 권한.** 수업마다 '편집 허용' 또는 '보기 전용'을 고를 수 있고, 접속 중인 학생에게 바로 적용됩니다. 보기 전용에서도 화면 이동·확대와 동영상 재생은 가능하며, 선생님(관리자)은 항상 편집할 수 있습니다.
- **실시간 동기화.** 보드 내용과 참여자 커서·이름을 자체 WebSocket으로 맞춥니다. 수업별 보드는 SQLite에 저장됩니다.
- **마우스 휠 확대/축소.** 데스크톱 마우스 휠은 커서 위치를 기준으로 확대·축소합니다. 트랙패드 두 손가락 패닝과 핀치 확대는 그대로 둡니다.
- **자료 업로드.** 이미지, 동영상, PDF, 오피스·한글 문서, zip, 텍스트를 보드에 올릴 수 있습니다. 파일당 한도는 500MB입니다. 동영상은 필요하면 ffmpeg로 H.264 MP4로 변환합니다.

## 구성

- `app/`: Node.js 서버와 React/Excalidraw 클라이언트. Docker 이미지는 소스에서 직접 빌드합니다.
- `docker-compose.yml`: 앱 컨테이너와, HTTPS 공개용 Tailscale 컨테이너.
- `ts-serve.json`: Tailscale Funnel 설정. 443 포트로 들어오는 HTTPS를 앱(3000번 포트)으로 넘깁니다.
- `data/`(실행 시 생성): 수업 목록, 보드 DB, 업로드 파일, 서명용 비밀 키. 이 저장소에는 넣지 않습니다.

로컬에서는 `http://localhost:3000`만으로도 쓸 수 있습니다. Tailscale Funnel은 인터넷으로 공개할 때 쓰면 됩니다.

## 실행 방법

1. `.env.example`을 `.env`로 복사하고 `ADMIN_PASSWORD`를 바꿉니다. 이 값이 없으면 서버가 시작되지 않습니다.
2. 로컬만 쓸 거면 `TS_AUTHKEY`는 비워 두세요. Funnel로 공개할 때는 Tailscale auth key를 넣습니다. 실제 키는 커밋하지 마세요.
3. 아래 명령을 실행합니다.

```bash
cp .env.example .env
docker compose up -d --build
```

- 학생 입장: http://localhost:3000/
- 관리자: http://localhost:3000/admin

소스만 빌드해 보려면 `app/`에서 `npm ci && npm run build`를 실행하면 됩니다.

## 라이선스

MIT. 저작권자는 HappyFactory입니다. 보드는 Excalidraw를 의존성으로 쓰며, Excalidraw 역시 MIT 라이선스입니다.
