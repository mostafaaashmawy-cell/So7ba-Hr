import type { Metadata } from 'next';
import LegalPageShell from '@/components/legal/LegalPageShell';
import { getRequestLanguage } from '@/lib/i18n/requestLanguage';

export const metadata: Metadata = {
  title: 'Privacy Policy | HumAi',
  robots: { index: false },
};

export default async function PrivacyPage() {
  const language = await getRequestLanguage();
  const isRtl = language === 'ar';

  return (
    <LegalPageShell language={language} title={isRtl ? 'سياسة الخصوصية' : 'Privacy Policy'}>
      {isRtl ? <PrivacyArabic /> : <PrivacyEnglish />}
    </LegalPageShell>
  );
}

function PrivacyEnglish() {
  return (
    <>
      <p>
        This draft privacy notice describes data the HumAi application currently handles, based on the product
        code. Unknown details are marked <strong>[TO BE CONFIRMED]</strong>. This page is a placeholder and is
        not legal advice.
      </p>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">1. Data collected</h2>
        <ul className="list-disc space-y-1 ps-5">
          <li>Account data such as work email and name.</li>
          <li>
            HR profile data, which may include national ID, salary, bank or wallet payout details, insurance
            information, and uploaded employee documents.
          </li>
          <li>Attendance records, including GPS coordinates captured at check-in when location is used.</li>
          <li>Audit-log metadata that may include IP address and user-agent.</li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">2. Purposes</h2>
        <p>
          Data is used to operate company HR, attendance, leave, payroll, document storage, authentication,
          security audit logging, and related support of the subscribed workspace.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">3. Controller and processor</h2>
        <p>
          The customer company is described here as the controller of employee HR data, and Humai as a processor
          acting on the company&apos;s instructions. This allocation: <strong>[TO BE CONFIRMED by counsel]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">4. Sub-processors</h2>
        <ul className="list-disc space-y-1 ps-5">
          <li>Supabase for database, authentication, and file storage (EU region eu-west-1).</li>
          <li>Vercel for application hosting.</li>
          <li>
            WhatsApp / n8n AI assistant, where that integration is enabled for a company:{' '}
            <strong>[TO BE CONFIRMED]</strong>.
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">5. Retention</h2>
        <p>
          Retention periods for account, HR, attendance, payroll, documents, and audit logs:{' '}
          <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">6. Security measures currently implemented</h2>
        <ul className="list-disc space-y-1 ps-5">
          <li>Tenant isolation using database row-level security.</li>
          <li>Private document storage with time-limited signed URLs.</li>
          <li>HTTPS for application traffic.</li>
        </ul>
        <p>This list describes measures present in the product. It is not a certification or guarantee.</p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">7. Data-subject rights</h2>
        <p>
          Individuals may have rights to access, correct, or request deletion of personal data, subject to the
          customer company&apos;s instructions and applicable law. Reference to Egyptian Personal Data Protection
          Law No. 151 of 2020: <strong>[reference to be confirmed by counsel]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">8. Cookies and local storage</h2>
        <ul className="list-disc space-y-1 ps-5">
          <li>Authentication and session cookies used to keep a user signed in.</li>
          <li>
            The <code>so7ba-lang</code> cookie, which stores the selected interface language.
          </li>
          <li>Browser localStorage and service-worker cache used for language preference and app assets.</li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">9. Contact</h2>
        <p>
          Legal entity name: <strong>[TO BE CONFIRMED]</strong>
          <br />
          Address: <strong>[TO BE CONFIRMED]</strong>
          <br />
          Contact email: <strong>[TO BE CONFIRMED]</strong>
        </p>
      </section>
    </>
  );
}

function PrivacyArabic() {
  return (
    <>
      <p>
        يوضح إشعار الخصوصية المسود هذا البيانات التي يتعامل معها تطبيق HumAi حالياً استناداً إلى كود المنتج.
        التفاصيل غير المعروفة معلّمة بعبارة <strong>[TO BE CONFIRMED]</strong>. هذه الصفحة نص مؤقت وليست استشارة
        قانونية.
      </p>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">1. البيانات التي يتم جمعها</h2>
        <ul className="list-disc space-y-1 ps-5">
          <li>بيانات الحساب مثل البريد الإلكتروني للعمل والاسم.</li>
          <li>
            بيانات الملف الوظيفي، وقد تشمل الرقم القومي والراتب وبيانات التحويل البنكي أو المحفظة والتأمين
            والمستندات المرفوعة للموظف.
          </li>
          <li>سجلات الحضور، بما في ذلك إحداثيات الموقع عند تسجيل الحضور إذا تم استخدام الموقع.</li>
          <li>بيانات سجل المراجعة التي قد تتضمن عنوان IP ووكيل المستخدم.</li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">2. أغراض المعالجة</h2>
        <p>
          تُستخدم البيانات لتشغيل موارد الشركة البشرية والحضور والإجازات والرواتب وتخزين المستندات والمصادقة
          وسجل المراجعة الأمني ودعم مساحة العمل المشترك بها.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">3. المتحكم والمعالج</h2>
        <p>
          توصف الشركة العميلة هنا بأنها المتحكم في بيانات الموظفين، وتوصف Humai بأنها معالج يعمل وفق تعليمات
          الشركة. هذا التكييف: <strong>[TO BE CONFIRMED by counsel]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">4. المعالجون من الباطن</h2>
        <ul className="list-disc space-y-1 ps-5">
          <li>Supabase لقاعدة البيانات والمصادقة وتخزين الملفات (منطقة الاتحاد الأوروبي eu-west-1).</li>
          <li>Vercel لاستضافة التطبيق.</li>
          <li>
            مساعد واتساب / n8n، حيث تكون هذه التكامل مفعّلة لدى الشركة: <strong>[TO BE CONFIRMED]</strong>.
          </li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">5. الاحتفاظ</h2>
        <p>
          مدد الاحتفاظ ببيانات الحساب والموارد البشرية والحضور والرواتب والمستندات وسجلات المراجعة:{' '}
          <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">6. تدابير الأمن المطبقة حالياً</h2>
        <ul className="list-disc space-y-1 ps-5">
          <li>عزل المستأجرين عبر أمن الصفوف على مستوى قاعدة البيانات.</li>
          <li>تخزين خاص للمستندات مع روابط موقّعة محدودة المدة.</li>
          <li>HTTPS لحركة مرور التطبيق.</li>
        </ul>
        <p>تصف هذه القائمة تدابير موجودة في المنتج. وهي ليست شهادة أو ضماناً.</p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">7. حقوق أصحاب البيانات</h2>
        <p>
          قد يكون للأفراد حقوق في الاطلاع أو التصحيح أو طلب الحذف، وفق تعليمات الشركة العميلة والقانون المعمول
          به. الإشارة إلى قانون حماية البيانات الشخصية المصري رقم 151 لسنة 2020:{' '}
          <strong>[reference to be confirmed by counsel]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">8. ملفات تعريف الارتباط والتخزين المحلي</h2>
        <ul className="list-disc space-y-1 ps-5">
          <li>ملفات تعريف ارتباط المصادقة والجلسة لإبقاء المستخدم مسجلاً.</li>
          <li>
            ملف <code>so7ba-lang</code> الذي يحفظ لغة الواجهة المختارة.
          </li>
          <li>التخزين المحلي للمتصفح وذاكرة عامل الخدمة لتفضيل اللغة وملفات التطبيق.</li>
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">9. التواصل</h2>
        <p>
          اسم الكيان القانوني: <strong>[TO BE CONFIRMED]</strong>
          <br />
          العنوان: <strong>[TO BE CONFIRMED]</strong>
          <br />
          البريد الإلكتروني: <strong>[TO BE CONFIRMED]</strong>
        </p>
      </section>
    </>
  );
}
