# Shell UI tests (break tests)

The App Store app is the WebView shell (`com.wymas.Playbook`), whose Xcode
project lives outside this repo (Desktop `Playbook/`). These files are meant to
be dropped into it:

- `PlaySaveBreakTests.swift` → `PlaybookUITests/` (synchronized group; no project edits).
- `PlaySaveQA.xcscheme` → `Playbook.xcodeproj/xcshareddata/xcschemes/`. The
  existing `Playbook` scheme has no test action, so `xcodebuild test` refuses it.

Run (Debug build, simulator, local web app):

```bash
cd preview && npx vite --host 127.0.0.1 --port 5199 &
export TEST_RUNNER_PB_WEB_URL=http://127.0.0.1:5199/
export TEST_RUNNER_PB_QA_LOGIN='email:password'   # throwaway Supabase test user
xcodebuild test -project Playbook.xcodeproj -scheme PlaySaveQA \
  -destination 'platform=iOS Simulator,name=PlaySave QA' -parallel-testing-enabled NO \
  -derivedDataPath /tmp/pbqa-dd CODE_SIGNING_ALLOWED=NO
```

The web-level regression suite (faster, no Mac needed) is `preview/qa/break-tests.mjs`.
