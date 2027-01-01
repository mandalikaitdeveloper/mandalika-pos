# Released app versions

POS app builds (APK) and tablet updates (OTA), newest first.

- Add the row in the same sitting as the release: `make ota-release` prints it, and so does the summary of the Android
  build (`android-release.yml`).
- A value that was not written down reads `not recorded`. Do not fill a gap by guessing. A value marked
  `(shortened)` or ending in `...` is only the beginning, as it was noted at the time.
- Date: the day of the release as it was recorded (the printed rows use UTC).
- Id: the release id of a tablet update, the workflow run of an APK.
- The commits of APK 1.9, 2.0 and 2.1 are written as their release manifests say; they are no longer in this
  repository.
- A tablet update for an app file older than the one in the code needs the number and the commit of that app file: take
  both from its APK row (RUNBOOK, "Web-layer OTA").
- Releases older than the rows below are not listed. The Backoffice list (Pengaturan > Tablet POS) shows what the
  server has now; this file is the record over time.

| Date | Kind | Environment | Version | APK build | Commit | SHA-256 | Type | Id |
|---|---|---|---|---|---|---|---|---|
| 2027-01-01 | OTA | staging | 2.43.0 | 15 | `a0d4028c296fc3ec44be93077eea46537bc96548` | `47df0422e49b1d57c9d4b41d45c88e17222d5a9b1f31a473399f3d320cc4b974` | test | 91a951f5-2ce4-4f64-a179-ba159e73492e |
| 2026-12-31 | OTA | staging | 2.42.0 | 15 | `ce15c74b0ba6d0c703e287f4f4429d6410afd813` | `92e3e3b293525dc511c6ada5e20d9ab014b12e55b3154f9b012d39c56c1cdab9` | test | 2a7e8507-6407-411c-92db-0c9bb01b19cd |
| 2026-12-31 | OTA | staging | 2.41.0 | 15 | `d7751858eb3d98c9b3b5fa13ee87fbfb2250e8f0` | `13e58ace15a7eacaf0764da7509113f1eb4b5e7896515194d8b8ed7b91145067` | test | ba4dfadb-9f95-41e9-9362-9d876110cab9 |
| 2026-12-31 | OTA | staging | 2.40.0 | 15 | `b29bc3f2b6cea850385369f737712aad50399c2e` | `f6d281d9b22d08c06728d4d2c670d2223eb6728122ac3f5ef206bb2ac0208fb9` | test | 79bd2cb2-afb0-4fa5-9aec-79e0234b0335 |
| 2026-12-31 | OTA | staging | 2.39.0 | 15 | `781f7f4e79a76e06ba98f61169596d2083429ecc` | `e3eeccd5992e5701806f86a786f4885b5b6a905c0f764f738cc57ac8737ce347` | test | fcab89f3-d1e3-4cbe-882a-2acde53bdeda |
| 2026-12-31 | APK | staging | 2.4 | 15 | `2042808a026fbb6d6919c5ab274c10afa012fa61` | `b324abf3731f93d68abfee39a5800d39f60ffb203e38b06e245502ebac11148d` | test | run 52954906658 |
| 2026-12-31 | OTA | staging | 2.38.2 (withdrawn the same day, a test of an update that cannot start) | 14 | `12e1752486c721b2d007c5e5961cd2ee630b776a` | `15587c1f7996763351a087812845cdea9b8e4ae7360bb9ff6b65461f5299d479` | test | f84e429f-3132-43c6-b9c2-16baa3a3ed24 |
| 2026-12-31 | OTA | staging | 2.38.1 (withdrawn the same day, a test of an update that cannot start) | 14 | `12e1752486c721b2d007c5e5961cd2ee630b776a` | `15587c1f7996763351a087812845cdea9b8e4ae7360bb9ff6b65461f5299d479` | test | 58dd684c-231e-4450-8393-2da26c41e922 |
| 2026-12-31 | OTA | staging | 2.38.0 | 14 | `12e1752486c721b2d007c5e5961cd2ee630b776a` | `e1231b1102155b726ed842bb410bc4ffbde76942d03761e222146e5672b2333a` | test | d0a7222d-863d-48d3-b963-fcddce19da73 |
| 2026-12-31 | OTA | staging | 2.37.1 (withdrawn the same day, a test of an update that cannot start) | 14 | `ea749a24476731304c4789f2be81e18f51589cbf` | `f43e6e3d40da0bdd9fde0221dceb0d0d9ed2ec9219ab76c0becc14f59c62c7e4` | test | d5e3ef12-37c8-4efa-8a5b-f1f93f70724d |
| 2026-12-31 | OTA | staging | 2.37.0 | 14 | `ea749a24476731304c4789f2be81e18f51589cbf` | `691a08b633fbdedff233ddb6c9c659bd3a7b5f08bd74e3d310d439b7d802e4af` | test | bae86a52-f104-4ecd-9ff6-b7edf26b3ef1 |
| 2026-12-30 | OTA | staging | 2.36.0 | 14 | `fe635a939443bfe793e900d581b6c5ca2c02393a` | `f0519b75d1fb28f809a2bee3a0d464ef8feb2954f7ef3f942a75c8a8d9aa7195` | test | 706f64bc-94c7-405d-9d9f-404945f12f6f |
| 2026-12-30 | OTA | staging | 2.35.0 | 14 | `8dc333bfe8998f154268b9ce102633a7f36c2ca3` | `3f7182f8653d4f99f3d6be006fe40f784eb463068d51ebde63f553e0110b137a` | test | 4e0650a8-4b8a-4701-86d9-79f2a13b10ec |
| 2026-12-29 | OTA | staging | 2.34.1 (withdrawn the same day, a test of withdrawing) | 14 | `600810d3fb5ebaa0ece1472d269ddb5a01ab3d01` | `6a49134dc3e0eb9aeb1b2f6149d715d23b5f7663a0f127d1d7221a6d26d0165a` | test | 6d32f9cc-7553-41be-a4fb-87f8df899acd |
| 2026-12-29 | OTA | staging | 2.34.0 | 14 | `600810d3fb5ebaa0ece1472d269ddb5a01ab3d01` | `05abe8024a941c4057a335288ac82900c92b19960b6f9245566ad7795a9de128` | test | 6925b5f1-fb2d-4d91-a980-ff9069decf58 |
| 2026-12-29 | OTA | staging | 2.33.0 | 14 | `1d1896e9f581b92c5c38265dc097cf5d9ef27163` | `e33990cbfdf31e2826600a32b982739980c305c8ae009aada61eb653b0480c13` | test | 3c8dfe22-9549-4a65-835f-9dcd8da4be99 |
| 2026-12-28 | APK | staging | 2.3 | 14 | `8f9dea6f81228413d65450c513029273a36c88e1` | `14e4307597b4e72ae1e6e0fa2eba3796a85658767b36329220ea249120bdb30c` | test | run 51717017900 |
| 2026-12-25 | OTA | staging | 2.32.0 | 14 | `018273fa513b626bdf806c323fb7c7986fe04528` | `83de99a4148435b992bc8afb5fe1fc0fd39a91cb88f162b9bc933a208c779f38` | not recorded | 72dd822a-5d4c-442a-9c42-73cee594062b |
| 2026-12-25 | OTA | staging | 2.31.0 | 14 | `f9b2f0219afdc827292ebabc03216f9c6380fdba` | `afa2240af58ee9dee5d137378ca290c7ae9dd0bfaa7e82446cbcbef4a1585ccf` | not recorded | 2523890e-776c-4af3-b4e1-4ca33ca3ac21 |
| 2026-12-24 | APK | staging | 2.3 | 14 | `f9b2f0219afdc827292ebabc03216f9c6380fdba` | `77c6b544147bf75d4f1f9090461da65de3ae07572d1a0e0a448fb8ae2492e03c` | test | run 51672651505 |
| 2026-12-05 | OTA | production | 2.30.0 | 14 | `a6630296d22a05097264fa08bf3ee0228311c577` | not recorded | not recorded | 00869d50... |
| 2026-12-05 | OTA | production | 2.29.0 | 14 | `887facc5d3123bcc13052991e17a4c70d4bbafb0` | not recorded | not recorded | 82effec1... |
| 2026-12-05 | OTA | production | 2.28.0 | 14 | `4aabfdd053d72e41fb395af745eaf42706d19414` | not recorded | not recorded | 13692639... |
| 2026-12-03 | OTA | production | 2.27.0 | 14 | `c8f34ba835c287ac52cf054f407e7e6f324adb68` | not recorded | not recorded | b73823bd... |
| 2026-12-02 | OTA | production | 2.26.0 | 14 | `0707f581ccd4d28790d000918f41ebb5c4e387ea` | not recorded | not recorded | bacffea8... |
| 2026-11-28 | OTA | production | 2.25.0 | 14 | `ba4160288f5d1b6de2acfb752e5733ae430a7c42` | not recorded | not recorded | 1c6ec404... |
| 2026-11-27 | OTA | production | 2.24.0 | not recorded | not recorded | not recorded | not recorded | 076efaf9... |
| 2026-11-26 | OTA | production | 2.23.1 | not recorded | not recorded | not recorded | not recorded | 3a54cde0... |
| 2026-11-26 | OTA | production | 2.23.0 | not recorded | not recorded | not recorded | not recorded | af313e4d... |
| 2026-11-24 | OTA | production | 2.22.0 | not recorded | `768792620315e4bfaba6862d1019550ba5799083` | not recorded | not recorded | 7fdbda9a... |
| 2026-11-24 | OTA | production | 2.21.0 | not recorded | `6c375a5b87ec1f60c6bf38f771929e8496f408fb` | not recorded | not recorded | 3c1abbad... |
| 2026-11-23 | OTA | production | 2.20.1 | 14 | `b67454cd1193e761388cecea50f655f9c456fe65` | `af5f9d36` (shortened) | not recorded | ec2e37d4... |
| 2026-11-20 | OTA | production | 2.20.0 (registered again on a new database) | not recorded | `f3e264b3c213ec653062444784df478f76711b78` | `c82fefb6` (shortened) | not recorded | 92ccec55... |
| 2026-11-18 | OTA | production | 2.20.0 | 14 | `f3e264b3c213ec653062444784df478f76711b78` | `6fb5f3d7` (shortened) | not recorded | 2c1b5b73... |
| 2026-11-17 | OTA | production | 2.19.0 | 14 | not recorded | `76bb1d39` (shortened) | not recorded | cb3e601d... |
| 2026-11-17 | OTA | production | 2.18.0 | 14 | `56b0b742c68620a7bfe50c9f4ee937eb96d3132e` | not recorded | not recorded | not recorded |
| 2026-11-17 | OTA | production | 2.17.1 | 14 | `ea7edaa8d6c593d3e91420ed5c7d7022d8c4983a` | `d4e88633` (shortened) | not recorded | e8b3f22d... |
| 2026-11-17 | OTA | production | 2.17.0 | 14 | `2f0e32e367f92eaf3252db0de79d9c858e34d349` | `962896a7` (shortened) | not recorded | ff4eda5b... |
| 2026-11-10 | APK | production | 2.3 | 14 | `cdcfa44e301e999afd1f0e6f6059cdadd07a2d2e` | `11fb7cbf` (shortened) | test | run 42754707726 |
| 2026-11-09 | APK | production | 2.2 | 13 | `db4cca71b489170d5f026aec3854116da274f1b5` | `75f0db01` (shortened) | test | run 42645099571 |
| 2026-10-15 | APK | production | 2.1 | 12 | `a2cffe3cbcc4b8f7da1d065c1a57b12ee79f680a` | `db1deae1de4736f837c39d21dbd272e0fe38b502ee5b005383588afa28c28e0d` | test | run 38750599071 |
| 2026-10-14 | APK | production | 2.0 | 11 | `374e14a2867e7b36a2e5ed8147c904bce654233e` | `4f4dc428dcb17ec6d2de4dc1d650222e351e98c643ecabc8a8133c0d0bbc1500` | test | run 38631533645 |
| 2026-10-12 | APK | production | 1.9 | 10 | `f08c94f0a266d79574680a55ec07e907960160b9` | `ceaf16cb4b0b35ddbc76651b3d210de1920b254791616e6ea547f1ddef3e3ac4` | test | run 38238041869 |
