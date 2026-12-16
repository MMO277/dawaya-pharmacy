# دوايا صيدليات — Dawaya Pharmacy

تطبيق الصيدليات الشريكة لمنصة دوايا، في ريبو مستقل بكوده لوحده،
ومتوصل بدوايا الأساسي من ورا على نفس البنية.

## modeled on main Dawaya
- نفس طريقة بناء دوايا الأساسي: Vite + React + TypeScript + Capacitor.
- `capacitor.config.ts` على نفس نمط دوايا الأساسي (`com.dawaya.health` /
  `DAWAYA | دوايا` / `webDir: dist` / Splash وStatusBar كحلي `#101E36`)،
  هنا `appId: online.dawaya.pharmacy` و`appName: دوايا صيدليات`.
- نفس توكنز التصميم واللوجو الأصلي (`public/brand/dawaya-icon.svg`).
- أي تحديث في كود الويب يوصل للتطبيق بعد `npm run cap:sync`.

## الربط بدوايا الأساسي
- نفس مشروع Firebase: `dawaya-343f8` (خطة Spark المجانية، من غير أي خطة مدفوعة).
- نفس حساب Google: صاحب الصيدلية اللي واخد دور `pharmacy_owner` في دوايا
  الأساسي يدخل هنا مباشرة. التسجيل مغلق: طلب انضمام + موافقة صاحب المنصة
  (`owner` / `super_admin` / `admin`)، والإدارة ظاهرة لحساب صاحب المنصة بس.
- طلب العميل من دوايا الأساسي يوصل لصيدليته هنا، والقبول/الرفض/التعديل/البديل
  يرجع للعميل. شات وروشتة خاصان بين العميل وصيدليته، حذف تلقائي 12/24 ساعة.
- عزل كامل: كل صيدلية تشوف طلباتها ومخزونها وشاتها بس.
- ربط سيستم الصيدلية: API/Webhook، برنامج وسيط، ملفات دورية، Excel، يدوي.

## الحالة
هيكل بداية (skeleton). الواجهة الكاملة من البروتوتايب المعتمد
(Space `dwy-llsydlyt`): طلبات، رسائل وروشتات، مخزون وجرد Excel ذكي،
أكواد خصم، تقارير، حساب، ربط سيستم، تنبيهات، تقييمات، طوارئ.

## تشغيل
```bash
npm install
npm run dev
npm run build
npm run cap:add-android   # يحتاج Android Studio / Java SDK
npm run cap:sync
npm run cap:android
```
نسخة Android القابلة للتنزيل بتتبني وتتوقع بمفتاح صاحب المنصة على جهاز
عليه Android Studio.
