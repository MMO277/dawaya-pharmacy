# توقيع نسخة Android (Release Signing) — دوايا صيدليات

## الخطوة الواحدة المطلوبة من صاحب المنصة

الـ workflow جاهز ومتجرّب (بناء Release بمفتاح مؤقت اترمى بعد
الاختبار، من غير نشر). اللي ناقص خطوة واحدة بس ما ينفعش حد يعملها
غيرك: **اعمل مفتاح الـ Release على جهازك واحتفظ بنسخته الاحتياطية
وكلمة سره عندك، وبعدين حط الأربعة Secrets** (الخطوات تحت بالترتيب).

ليه ما اتعملش المفتاح تلقائيًا؟ لأن GitHub Secrets كتابة فقط:
ينفع البناء يستخدمها، بس ما ينفعش حد يسترجعها أو يعمل منها نسخة
احتياطية بعد كده. لو المفتاح اتولّد واتحفظ هناك بس وضاع الحساب أو
الـ Secrets، ما فيش أي طريقة لاسترجاعه، وكل صيدلية هتضطر تمسح
التطبيق وتثبّته من أول وجديد. المفتاح لازم يبقى عندك إنت نسخة منه
بره GitHub (هارد خارجي + مدير كلمات سر) قبل ما يتحط في الـ Secrets.

لحد ما الخطوة دي تتعمل، البناء بيكمل مؤقتًا بمفتاح Debug مع تحذير
واضح في اللوج، وأول ما الـ Secrets تتحط بيتحول لـ Release لوحده
وبيتأكد تلقائيًا إن الموقّع مش مفتاح الـ Debug.

## ليه ده مهم؟

النسخة الحالية بتتوقّع بمفتاح Debug موجود جوه الريبو
(`resources/debug.keystore` وكلمة سره معروفة). أي حد معاه الريبو يقدر
يوقّع نسخة مزيفة بنفس توقيع التطبيق، وأندرويد هيقبلها كتحديث.
الحل: مفتاح Release خاص بصاحب المنصة، مش موجود في الريبو خالص،
والبناء على GitHub بياخده من Secrets وقت البناء بس.

الـ workflow (`.github/workflows/build-apk.yml`) جاهز من دلوقتي:

- لو الـ Secrets اللي تحت موجودة → بيبني APK موقّع Release
  (`assembleRelease`) وينشره في نفس مكان التنزيل `apk-latest`.
- لو لسه مش موجودة → بيكمل بالـ Debug مؤقتًا مع تحذير واضح في اللوج،
  عشان البناء ما يقفش. أول ما تحط الـ Secrets بيتحول لوحده.

## خطوات مرة واحدة (على جهازك، مش في الريبو)

### 1) اعمل مفتاح Release واحفظه بره الريبو

محتاج Java (أي JDK حديث). من فولدر بره الريبو تمامًا:

```bash
keytool -genkeypair -v \
  -keystore dawaya-pharmacy-release.jks \
  -alias dawaya-pharmacy \
  -keyalg RSA -keysize 2048 -validity 10000
```

هيطلب كلمة سر للـ keystore وكلمة سر للمفتاح وبيانات تعريفية بسيطة.
**اختار كلمة سر واحدة قوية واستخدمها للاتنين** (نوع PKCS12 الحديث
بيشترط كلمة سر المفتاح = كلمة سر الـ keystore، ولو اختلفوا البناء
هيفشل وقت التوقيع).

**قواعد ما تتكسرش:**

- الملف ده وكلمات سره ما يدخلوش الريبو، ولا يتبعتوا في شات أو إيميل.
- اعمل نسختين احتياطي في مكانين مختلفين (مثلًا هارد خارجي + مدير
  كلمات سر). لو المفتاح ضاع، أي نسخة مثبّتة عند الصيدليات مش هتقبل
  تحديث تاني بنفس التوقيع، وهنضطر نلغي التثبيت ونثبّت من أول وجديد
  عند كل صيدلية.
- `.gitignore` بيمنع `*.keystore` و`*.jks` و`key.properties` من الدخول
  بالغلط، بس ما تعتمدش عليه لوحده.

### 2) سجّل بصمة المفتاح في Firebase

تسجيل Google الأصلي في التطبيق بيشتغل ببصمة شهادة التوقيع:

```bash
keytool -list -v -keystore dawaya-pharmacy-release.jks -alias dawaya-pharmacy
```

خد قيم `SHA1` و`SHA256` وحطهم في:
Firebase Console ← مشروع `dawaya-343f8` ← إعدادات المشروع ← تطبيق
Android `online.dawaya.pharmacy` ← Add fingerprint.
سيب بصمة الـ Debug موجودة في مرحلة الانتقال، وشيلها بعد ما كل
الصيدليات تنتقل لنسخة الـ Release. لو Firebase طلب تنزيل
`google-services.json` جديد بعد إضافة البصمة، نزّله وحطّه مكان
`resources/google-services.json` (الملف ده مش سر).

### 3) حط المفتاح في GitHub Secrets

حوّل ملف المفتاح لـ base64 (سطر واحد):

```bash
# Linux / macOS
base64 -w0 dawaya-pharmacy-release.jks > keystore-base64.txt
# macOS من غير -w0:
base64 -i dawaya-pharmacy-release.jks | tr -d '\n' > keystore-base64.txt
```

```powershell
# Windows PowerShell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("dawaya-pharmacy-release.jks")) | Set-Content -NoNewline keystore-base64.txt
```

وبعدين في GitHub: الريبو `MMO277/dawaya-pharmacy` ← Settings ←
Secrets and variables ← Actions ← New repository secret، واعمل
الأربعة دول بالظبط:

| اسم الـ Secret | القيمة |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | محتوى `keystore-base64.txt` كله |
| `ANDROID_KEYSTORE_PASSWORD` | كلمة سر الـ keystore |
| `ANDROID_KEY_ALIAS` | `dawaya-pharmacy` |
| `ANDROID_KEY_PASSWORD` | نفس كلمة سر الـ keystore بالظبط (PKCS12) |

امسح `keystore-base64.txt` من جهازك بعد ما تخلص (هو نسخة من المفتاح).

### 4) ابنِ واتأكد

شغّل الـ workflow يدويًا (Actions ← Build Dawaya Pharmacies APK ←
Run workflow) أو ادفع أي تعديل على `main`. في اللوج لازم تشوف:

- `Release signing secret found: building a release-signed APK.`
- بصمات `SHA1`/`SHA256` في خطوة التوقيع، مطابقة للي سجلتها في Firebase.
- خطوة `Verify APK signature` طابعة شهادة الموقّع.
- اسم الـ Release بقى `Dawaya Pharmacies APK (release)`.

ونزّل النسخة وجرّبها على موبايل (تسجيل Google وفتح الطلبات) قبل ما
توزعها على الصيدليات؛ نسخة الـ Release بتتبني بتصغير كود (minify)
مختلف عن نسخة الـ Debug، فلازم تجربة حقيقية مرة واحدة على الأقل.

لو أي Secret من الأربعة ناقص، البناء بيقف بخطأ واضح ومش بيطلع نسخة
Debug بالغلط.

## الانتقال عند الصيدليات (إعادة تثبيت مرة واحدة)

نسخة الـ Release توقيعها مختلف عن نسخة الـ Debug المثبّتة، فأندرويد
هيرفض تثبيتها فوق القديمة (رسالة تعارض توقيع). الحل مرة واحدة لكل جهاز:

1. امسح تطبيق «دوايا صيدليات» القديم من الجهاز.
2. ثبّت الـ APK الجديد من `apk-latest`.
3. سجّل دخول Google من جديد. بيانات الصيدلية والطلبات في السحابة
   (Firestore) مش بتضيع؛ اللي بيتمسح هو بيانات الجهاز المحلية بس.

بعد كده كل تحديث بيتركّب فوق اللي قبله عادي، لأن التوقيع ثابت
و`versionCode` بيزيد تلقائيًا مع كل بناء على GitHub
(`10000 + رقم تشغيل الـ workflow`).

## بعد أول بناء Release ناجح ومتأكد منه

خطوة تنظيف أخيرة في commit منفصل:

1. امسح `resources/debug.keystore` من الريبو.
2. شيل بصمة الـ Debug من Firebase.
3. (اختياري) شيل خطوة الـ Debug fallback من الـ workflow، أو سيبها:
   من غير الملف ومن غير Secrets هتطلع نسخة بمفتاح مؤقت من جهاز البناء
   مع تحذير، ومش هتتركّب كتحديث فوق أي نسخة موجودة.

لحد ما الخطوة دي تتعمل، ما تمسحش `resources/debug.keystore`: هو اللي
مخلي نسخ الـ Debug الحالية تقبل تحديثات فوق بعضها أثناء الانتقال.

## ملحوظة Play Store

لو التطبيق راح Google Play بعدين، Play App Signing بيبقى طبقة توقيع
إضافية من Google، ومفتاح الـ Release ده بيبقى مفتاح الرفع (upload key).
برضه يفضل محفوظ بره الريبو بنفس القواعد.
