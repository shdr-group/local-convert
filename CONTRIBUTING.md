# Contributing

Thanks for helping. A few rules keep LocalConvert private, small and easy to extend.

1. **Nothing leaves the device.** No network requests at runtime except the
   site's own static files. No analytics, CDNs, web fonts or remote APIs.
2. **No build step, no framework.** Plain ES modules. Third-party code goes into
   `vendor/<name>-<version>/` unmodified, with an entry in
   `vendor/THIRD-PARTY-NOTICES.md`. Permissive licences only (MIT, BSD, Apache-2.0,
   ISC, MPL); copyleft code must stay a separate, lazily loaded file.
3. **Treat input as hostile.** Never put file-derived HTML/SVG into the page, never
   use `innerHTML` or `eval`, check sizes before decoding, sanitise names.
4. **Only real conversions.** A converter is listed only if it works; add tests.
5. **Three languages.** Every new UI string or error message needs English, Uzbek
   (Latin) and Russian text.

Workflow:

```sh
node --test                         # unit tests
python tests/smoke.py               # browser smoke test
node tools/list-formats.mjs         # refresh the README conversions table
```

See "Add a converter" in the README for a worked example. Keep pull requests
focused, and describe what you tested.
