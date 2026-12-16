// دوايا صيدليات — skeleton modeled on the main Dawaya app.
// Full pharmacy UI comes from the approved prototype (Space dwy-llsydlyt):
// orders, messages/prescriptions, inventory + smart Excel import, discount codes,
// reports, account, system linking (API/Webhook/agent/files/Excel/manual).
export default function App() {
  return (
    <main className="shell">
      <header className="header">
        <img src="./brand/dawaya-icon.svg" alt="دوايا" width={44} height={44} />
        <div>
          <h1>دوايا صيدليات</h1>
          <p>تطبيق الصيدليات الشريكة</p>
        </div>
      </header>
      <section className="card">
        <h2>قيد التجهيز</h2>
        <p>
          ده هيكل التطبيق المستقل بنفس تصميم ولوجو دوايا الأساسي، ومتوصل على نفس
          Firebase وحساب Google والأدوار. الواجهة الكاملة من البروتوتايب المعتمد.
        </p>
      </section>
    </main>
  );
}
