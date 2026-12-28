/* المظهر يفتح فاتح لحد ما المستخدم يغيّره بنفسه؛ «حسب الجهاز» بس
 * لو اختاره صراحة. ملف خارجي (مش inline) عشان CSP script-src 'self'
 * يسمح بيه، وبيتنفذ قبل أول رسم فمفيش ومضة كحلي. */
try {
  var dwPref = localStorage.getItem('dawaya-pharmacy-appearance');
  if (dwPref !== 'dark' && dwPref !== 'system') dwPref = 'light';
  var dwDark = dwPref === 'dark' || (dwPref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dwDark ? 'dark' : 'light');
  document.documentElement.setAttribute('data-appearance', dwPref);
  document.documentElement.style.colorScheme = dwDark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').setAttribute('content', dwDark ? '#1D120C' : '#FBF3E9');
} catch (e) { /* الافتراضي فاتح */ }
