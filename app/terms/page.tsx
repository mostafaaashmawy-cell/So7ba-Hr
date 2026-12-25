import type { Metadata } from 'next';
import LegalPageShell from '@/components/legal/LegalPageShell';
import { getRequestLanguage } from '@/lib/i18n/requestLanguage';

export const metadata: Metadata = {
  title: 'Terms of Service | HumAi',
  robots: { index: false },
};

export default async function TermsPage() {
  const language = await getRequestLanguage();
  const isRtl = language === 'ar';

  return (
    <LegalPageShell language={language} title={isRtl ? 'شروط الخدمة' : 'Terms of Service'}>
      {isRtl ? <TermsArabic /> : <TermsEnglish />}
    </LegalPageShell>
  );
}

function TermsEnglish() {
  return (
    <>
      <p>
        These draft terms describe the HumAi service in general language. Unknown details are marked{' '}
        <strong>[TO BE CONFIRMED]</strong>. This page is a placeholder and is not legal advice.
      </p>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">1. Acceptance and eligibility</h2>
        <p>
          By accessing or using HumAi, you agree to these terms on behalf of yourself and, if applicable, the
          company you represent. You must be authorized to bind that company. Eligibility requirements beyond
          this statement: <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">2. The service</h2>
        <p>
          HumAi is a multi-tenant HR, attendance, and payroll operations platform for companies. Features may
          include employee records, attendance, leave, shifts, payroll calculations, and related administration
          tools. Specific modules available to a company depend on its configuration and order.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">3. Accounts and roles</h2>
        <p>
          Access is limited to invited or provisioned users. Roles in the product include employee, manager, and
          company super admin, plus a separate platform administration role. You are responsible for keeping
          login credentials confidential and for activity under your account.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">4. Acceptable use</h2>
        <p>
          You may use the service only for lawful company HR and operations purposes. You must not attempt to
          access another company&apos;s data, interfere with the service, upload malicious content, or use the
          service to violate applicable law.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">5. Subscription, fees, renewal, and suspension</h2>
        <p>
          Fees, billing cycle, renewal, and suspension are as agreed in your order. If an account is suspended
          or expires, access may be limited until the subscription is restored. Exact commercial terms:{' '}
          <strong>[TO BE CONFIRMED]</strong> where not stated in the order.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">6. Customer data and ownership</h2>
        <p>
          The customer company retains ownership of the HR and operations data it submits. HumAi processes that
          data to provide the service. Details of processing roles are described in the Privacy Policy and remain{' '}
          <strong>[TO BE CONFIRMED by counsel]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">7. Availability and changes</h2>
        <p>
          The service may change as features are added or updated. No uptime percentage, SLA, or uninterrupted
          availability is promised in this draft. Any availability commitment: <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">8. Liability limits</h2>
        <p>
          Limitations of liability, exclusions, and any cap on damages: <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">9. Termination and data export</h2>
        <p>
          Either party may end the subscription as agreed in the order. After termination, the customer may
          request export of its company data, subject to technical feasibility and any retention period{' '}
          <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">10. Governing law</h2>
        <p>
          These draft terms refer to the laws of Egypt. Governing law and the competent court:{' '}
          <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">11. Contact</h2>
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

function TermsArabic() {
  return (
    <>
      <p>
        تصف هذه الشروط المسودة خدمة HumAi بلغة عامة. التفاصيل غير المعروفة معلّمة بعبارة{' '}
        <strong>[TO BE CONFIRMED]</strong>. هذه الصفحة نص مؤقت وليست استشارة قانونية.
      </p>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">1. القبول والأهلية</h2>
        <p>
          باستخدام HumAi فإنك توافق على هذه الشروط نيابة عنك، وعند الاقتضاء نيابة عن الشركة التي تمثلها. يجب أن
          تكون مخوّلاً بإلزام تلك الشركة. أي شروط أهلية إضافية: <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">2. الخدمة</h2>
        <p>
          HumAi منصة متعددة المستأجرين لإدارة الموارد البشرية والحضور والرواتب للشركات. قد تشمل الميزات سجلات
          الموظفين والحضور والإجازات والورديات واحتساب الرواتب وأدوات الإدارة المرتبطة. الوحدات المتاحة لكل شركة
          تعتمد على إعدادها وطلب الاشتراك.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">3. الحسابات والأدوار</h2>
        <p>
          يقتصر الوصول على المستخدمين المدعوين أو المضافين. تشمل الأدوار في المنتج: موظف، ومدير، ومشرف عام
          للشركة، إضافة إلى دور إدارة المنصة المنفصل. أنت مسؤول عن سرية بيانات الدخول وعن النشاط الذي يتم عبر
          حسابك.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">4. الاستخدام المقبول</h2>
        <p>
          يجوز استخدام الخدمة فقط لأغراض الموارد البشرية والعمليات المشروعة للشركة. لا يجوز محاولة الوصول إلى
          بيانات شركة أخرى، أو تعطيل الخدمة، أو رفع محتوى ضار، أو استخدام الخدمة بما يخالف القانون المعمول به.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">5. الاشتراك والرسوم والتجديد والإيقاف</h2>
        <p>
          الرسوم ودورة الفوترة والتجديد والإيقاف تكون وفق ما تم الاتفاق عليه في طلب الاشتراك. إذا أُوقف الحساب أو
          انتهت صلاحيته فقد يُقيَّد الوصول حتى استعادة الاشتراك. الشروط التجارية غير الواردة في الطلب:{' '}
          <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">6. بيانات العميل والملكية</h2>
        <p>
          تحتفظ الشركة العميلة بملكية بيانات الموارد البشرية والعمليات التي تدخلها. تعالج HumAi تلك البيانات
          لتقديم الخدمة. تفاصيل أدوار المعالجة موضحة في سياسة الخصوصية وتبقى{' '}
          <strong>[TO BE CONFIRMED by counsel]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">7. التوفر والتغييرات</h2>
        <p>
          قد تتغير الخدمة عند إضافة الميزات أو تحديثها. لا تتضمن هذه المسودة نسبة تشغيل أو اتفاقية مستوى خدمة أو
          وعداً بتوفر غير منقطع. أي التزام يتعلق بالتوفر: <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">8. حدود المسؤولية</h2>
        <p>
          حدود المسؤولية والاستثناءات وأي سقف للتعويض: <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">9. الإنهاء وتصدير البيانات</h2>
        <p>
          يجوز لأي طرف إنهاء الاشتراك وفق ما تم الاتفاق عليه في الطلب. بعد الإنهاء يمكن للعميل طلب تصدير بيانات
          شركته، وفق الإمكانية التقنية وأي مدة احتفاظ <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">10. القانون الواجب التطبيق</h2>
        <p>
          تشير هذه المسودة إلى قوانين جمهورية مصر العربية. القانون الواجب التطبيق والمحكمة المختصة:{' '}
          <strong>[TO BE CONFIRMED]</strong>.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">11. التواصل</h2>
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
