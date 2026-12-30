'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import Navbar from '@/components/Navbar';
import { createClient } from '@/lib/supabase/client';
import {
  UserProfile,
  UserRole,
  DepartmentRecord,
  ShiftRecord,
  PayoutMethod,
  MilitaryStatus,
} from '@/lib/types/database';
import {
  Users,
  Search,
  Filter,
  Plus,
  Edit2,
  Trash2,
  Download,
  FileText,
  Building2,
  Clock,
  ShieldCheck,
  Briefcase,
  DollarSign,
  Phone,
  CreditCard,
  Wallet,
  Calendar,
  CheckCircle2,
  AlertCircle,
  X,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Eye,
  EyeOff,
  UserCheck,
  Send,
  Zap,
  Lock,
  Mail,
  Copy,
  KeyRound,
  Check,
} from 'lucide-react';
import { useLanguage } from '@/lib/context/LanguageContext';
import { exportToCSV } from '@/lib/utils/csvExport';
import { logAuditAction } from '@/lib/utils/auditLogger';
import DocumentUploader from '@/components/common/DocumentUploader';
import TenantSeatStatusCard, { TenantSeatStatusInfo } from '@/components/common/TenantSeatStatusCard';
import { canonicalEmployeeDocumentRef } from '@/lib/supabase/employeeDocuments';
import ExpiryAlertsPanel from '@/components/admin/ExpiryAlertsPanel';
import PlanUpgradePrompt from '@/components/common/PlanUpgradePrompt';
import { collectTenantExpiries } from '@/lib/utils/expiryAlerts';
import { formatUiNumber } from '@/lib/utils/dateUtils';
import { isPlanFeatureAllowed } from '@/lib/planGating';
import { useTenantSettings } from '@/lib/context/SettingsContext';

const MILITARY_STATUS_OPTIONS: { value: MilitaryStatus; labelEn: string; labelAr: string }[] = [
  { value: 'completed', labelEn: 'Completed (أدى الخدمة)', labelAr: 'أدى الخدمة العسكرية' },
  { value: 'exempted', labelEn: 'Exempted (معافى نهائي)', labelAr: 'معافى نهائياً' },
  { value: 'postponed', labelEn: 'Postponed (مؤجل)', labelAr: 'مؤجل' },
  { value: 'not_applicable', labelEn: 'Not Applicable (غير مطلوب / إناث)', labelAr: 'غير مطلوب / إناث' },
];

const PAYOUT_METHODS: { value: PayoutMethod; labelEn: string; labelAr: string; icon: string }[] = [
  { value: 'bank_transfer', labelEn: 'Bank Transfer (تحويل بنكي)', labelAr: 'تحويل بنكي', icon: 'bank' },
  { value: 'instapay', labelEn: 'InstaPay (إنستاباي)', labelAr: 'إنستاباي', icon: 'instapay' },
  { value: 'e_wallet', labelEn: 'E-Wallet (محفظة إلكترونية)', labelAr: 'محفظة إلكترونية', icon: 'wallet' },
  { value: 'fawry', labelEn: 'Fawry (فوري)', labelAr: 'فوري', icon: 'fawry' },
  { value: 'cash', labelEn: 'Cash (نقدي)', labelAr: 'نقدي', icon: 'cash' },
];

const CONTRACT_TYPES = ['Full-Time', 'Part-Time', 'Contractor', 'Internship', 'Remotely'];

interface EditFormState {
  id?: string;
  email: string;
  password?: string;
  full_name: string;
  full_name_ar: string;
  full_name_en: string;
  role: UserRole;
  mobile: string;
  national_id: string;
  id_expiry_date: string;
  residence_expiry: string;
  passport_expiry: string;
  birth_date: string;
  age: number;
  address: string;
  qualification: string;
  emergency_contact_phone: string;
  emergency_contact_relation: string;
  military_status: MilitaryStatus | string;

  // Employment
  job_title: string;
  department_id: string;
  manager_id: string;
  hire_date: string;
  contract_type: string;
  probation_period: number;
  probation_end_date: string;
  contract_end_date: string;
  annual_leave_allowance: number | '';
  casual_leave_allowance: number | '';
  sick_leave_allowance: number | '';
  shift_id: string;
  is_remote: boolean;
  is_flexible: boolean;
  required_daily_hours: number;

  // Financials
  basic_salary: number;
  commission_rate: number;
  income_tax_rate: number;
  social_insurance: number;
  health_insurance: number;
  insurance_number: string;
  payout_method: PayoutMethod | string;
  bank_name: string;
  bank_account_number: string;
  iban: string;
  wallet_phone_number: string;
  instapay_handle: string;
  fawry_mobile_number: string;

  // Documents
  national_id_front_url: string | null;
  national_id_back_url: string | null;
  criminal_record_url: string | null;
  graduation_cert_url: string | null;
  military_cert_url: string | null;
  insurance_print_url: string | null;
}

const emptyForm: EditFormState = {
  email: '',
  password: '',
  full_name: '',
  full_name_ar: '',
  full_name_en: '',
  role: 'employee',
  mobile: '',
  national_id: '',
  id_expiry_date: '',
  residence_expiry: '',
  passport_expiry: '',
  birth_date: '',
  age: 25,
  address: '',
  qualification: '',
  emergency_contact_phone: '',
  emergency_contact_relation: '',
  military_status: 'not_applicable',

  job_title: '',
  department_id: '',
  manager_id: '',
  hire_date: '',
  contract_type: 'Full-Time',
  probation_period: 3,
  probation_end_date: '',
  contract_end_date: '',
  annual_leave_allowance: '',
  casual_leave_allowance: '',
  sick_leave_allowance: '',
  shift_id: '',
  is_remote: false,
  is_flexible: false,
  required_daily_hours: 8,

  basic_salary: 6000,
  commission_rate: 5,
  income_tax_rate: 0,
  social_insurance: 0,
  health_insurance: 0,
  insurance_number: '',
  payout_method: 'cash',
  bank_name: '',
  bank_account_number: '',
  iban: '',
  wallet_phone_number: '',
  instapay_handle: '',
  fawry_mobile_number: '',

  national_id_front_url: null,
  national_id_back_url: null,
  criminal_record_url: null,
  graduation_cert_url: null,
  military_cert_url: null,
  insurance_print_url: null,
};

export default function EmployeeDirectoryPage() {
  const router = useRouter();
  const { isRtl } = useLanguage();
  const { planTier } = useTenantSettings();
  const supabase = createClient();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [departments, setDepartments] = useState<DepartmentRecord[]>([]);
  const [shifts, setShifts] = useState<ShiftRecord[]>([]);
  const [todayPresentCount, setTodayPresentCount] = useState<number>(0);
  const [todayLeaveCount, setTodayLeaveCount] = useState<number>(0);
  const [maxEmployees, setMaxEmployees] = useState<number | null>(null);
  const [seatStatus, setSeatStatus] = useState<TenantSeatStatusInfo | null>(null);

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [filterDept, setFilterDept] = useState('all');
  const [filterRole, setFilterRole] = useState('all');
  const [filterPayout, setFilterPayout] = useState('all');
  const [filterContract, setFilterContract] = useState('all');
  const [filterExpiry, setFilterExpiry] = useState('all');
  const [showExpiryPanel, setShowExpiryPanel] = useState(false);

  // Pagination state
  const [pageSize, setPageSize] = useState<number>(10);
  const [currentPage, setCurrentPage] = useState<number>(1);

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create');
  const [activeModalTab, setActiveModalTab] = useState<'identity' | 'job' | 'financials' | 'vault'>('identity');
  const [formData, setFormData] = useState<EditFormState>(emptyForm);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [createdCredentials, setCreatedCredentials] = useState<{
    name: string;
    email: string;
    password?: string;
    role: string;
  } | null>(null);
  const [copySuccess, setCopySuccess] = useState(false);

  const generateRandomPassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%&*';
    let pass = 'HumAi@';
    for (let i = 0; i < 6; i++) {
      pass += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    setFormData((prev) => ({ ...prev, password: pass }));
    setShowPassword(true);
  };

  const copyCredentialsToClipboard = (creds: { name: string; email: string; password?: string; role: string }) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://system.humai-hr.com';
    const text = isRtl
      ? `بيانات الدخول إلى منصة HumAi HR:\nالاسم: ${creds.name}\nالدور: ${creds.role}\nالبريد الإلكتروني: ${creds.email}\nكلمة المرور: ${creds.password || '(كلمة المرور الحالية)'}\nرابط تسجيل الدخول: ${origin}/login`
      : `HumAi HR Login Credentials:\nName: ${creds.name}\nRole: ${creds.role}\nEmail: ${creds.email}\nPassword: ${creds.password || '(Current password)'}\nLogin URL: ${origin}/login`;
    navigator.clipboard.writeText(text);
    setCopySuccess(true);
    setTimeout(() => setCopySuccess(false), 3000);
  };

  const isSuperAdmin = currentUser?.role === 'super_admin';
  const isManager = currentUser?.role === 'manager';
  const canEditFinancials = isSuperAdmin;

  const loadData = async () => {
    try {
      setLoading(true);
      const {
        data: { user: authUser },
      } = await supabase.auth.getUser();

      if (!authUser) return;

      const { data: profile, error: profileErr } = await supabase
        .from('users')
        .select('*')
        .eq('id', authUser.id)
        .maybeSingle();

      if (profileErr) {
        console.error('Error fetching user profile:', profileErr);
      }

      if (profile) {
        if (profile.role !== 'super_admin' && profile.role !== 'manager') {
          router.push('/dashboard/employee');
          return;
        }
        setCurrentUser(profile as UserProfile);

        // Fetch all employees in tenant
        const { data: userList, error: userListErr } = await supabase
          .from('users')
          .select('*, department:departments(name), shift:shifts(name, start_time, end_time)')
          .eq('tenant_id', profile.tenant_id)
          .order('full_name', { ascending: true });

        if (userListErr) {
          console.error('Error fetching employee list:', userListErr);
        } else if (userList) {
          const scopedUsers =
            profile.role === 'manager'
              ? (userList as UserProfile[]).filter((row) => row.manager_id === profile.id)
              : (userList as UserProfile[]);
          setUsers(scopedUsers);
        }

        // Fetch tenant seat limit
        const { data: tenantMeta } = await supabase
          .from('tenants')
          .select('max_employees')
          .eq('id', profile.tenant_id)
          .maybeSingle();
        setMaxEmployees(
          tenantMeta && typeof tenantMeta.max_employees === 'number'
            ? tenantMeta.max_employees
            : null
        );

        // Fetch departments
        const { data: depts, error: deptsErr } = await supabase
          .from('departments')
          .select('*')
          .eq('tenant_id', profile.tenant_id)
          .order('name');
        if (deptsErr) {
          console.error('Error fetching departments:', deptsErr);
        } else if (depts) {
          setDepartments(depts as DepartmentRecord[]);
        }

        // Fetch shifts
        const { data: shiftList, error: shiftListErr } = await supabase
          .from('shifts')
          .select('*')
          .eq('tenant_id', profile.tenant_id)
          .order('start_time');
        if (shiftListErr) {
          console.error('Error fetching shifts:', shiftListErr);
        } else if (shiftList) {
          setShifts(shiftList as ShiftRecord[]);
        }

        // Fetch today's operational stats
        const now = new Date();
        const localTodayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const utcTodayStr = now.toISOString().split('T')[0];
        const todayStr = localTodayStr;

        // Auto-close stale records for this tenant before computing stats
        try {
          await supabase.rpc('auto_close_stale_attendance', { p_tenant_id: profile.tenant_id });
        } catch (e) {
          console.warn('Auto close error on employees directory:', e);
        }

        const { data: attToday, error: attErr } = await supabase
          .from('attendance')
          .select('user_id')
          .eq('tenant_id', profile.tenant_id)
          .or(`date.eq.${localTodayStr},date.eq.${utcTodayStr},check_in_time.gte.${localTodayStr}T00:00:00,check_in_time.gte.${utcTodayStr}T00:00:00`);

        if (attErr) {
          console.error('Error fetching attendance stats:', attErr);
        } else if (attToday) {
          const uniquePresent = new Set(attToday.map((a) => a.user_id));
          setTodayPresentCount(uniquePresent.size);
        }

        const { data: leavesToday, error: leavesErr } = await supabase
          .from('leaves_permissions')
          .select('id')
          .eq('tenant_id', profile.tenant_id)
          .in('status', ['approved', 'active'])
          .eq('date', todayStr);

        if (leavesErr) {
          console.error('Error fetching leaves stats:', leavesErr);
        } else if (leavesToday) {
          setTodayLeaveCount(leavesToday.length);
        }
      }
    } catch (err) {
      console.error('Error loading employee directory:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (loading || users.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const editId = params.get('edit');
    if (!editId) return;
    const target = users.find((u) => u.id === editId);
    if (target) {
      handleEdit(target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, users]);

  // Filtered & Paginated records
  const filteredUsers = useMemo(() => {
    return users.filter((u) => {
      if (isManager && currentUser && u.manager_id !== currentUser.id) return false;
      const q = searchQuery.toLowerCase().trim();
      const nameMatch =
        u.full_name?.toLowerCase().includes(q) ||
        u.full_name_ar?.toLowerCase().includes(q) ||
        u.full_name_en?.toLowerCase().includes(q);
      const idMatch = u.national_id?.includes(q) || u.id_number?.includes(q);
      const phoneMatch = u.mobile?.includes(q) || u.emergency_contact_phone?.includes(q);
      const deptMatch = u.department?.name?.toLowerCase().includes(q);

      if (q && !nameMatch && !idMatch && !phoneMatch && !deptMatch) return false;
      if (filterDept !== 'all' && u.department_id !== filterDept) return false;
      if (filterRole !== 'all' && u.role !== filterRole) return false;
      if (filterPayout !== 'all' && (u.payout_method || 'cash') !== filterPayout) return false;
      if (filterContract !== 'all' && u.contract_type !== filterContract) return false;
      if (filterExpiry !== 'all') {
        const items = collectTenantExpiries([u]).filter((item) => item.status !== 'ok');
        if (filterExpiry === 'any' && items.length === 0) return false;
        if (filterExpiry !== 'any' && !items.some((item) => item.status === filterExpiry)) return false;
      }

      return true;
    });
  }, [users, searchQuery, filterDept, filterRole, filterPayout, filterContract, filterExpiry, isManager, currentUser]);

  const totalPages = Math.ceil(filteredUsers.length / pageSize) || 1;
  const paginatedUsers = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredUsers.slice(start, start + pageSize);
  }, [filteredUsers, currentPage, pageSize]);

  // Document completion counter helper
  const countDocs = (u: UserProfile) => {
    let count = 0;
    if (u.national_id_front_url) count++;
    if (u.national_id_back_url) count++;
    if (u.criminal_record_url) count++;
    if (u.graduation_cert_url || u.qualification_url) count++;
    if (u.military_cert_url) count++;
    if (u.insurance_print_url) count++;
    return count;
  };

  // Open Edit Modal
  const handleEdit = (u: UserProfile) => {
    setModalMode('edit');
    setActiveModalTab('identity');
    setMsg(null);
    setCreatedCredentials(null);
    setCopySuccess(false);
    setShowPassword(false);
    setFormData({
      id: u.id,
      email: u.email || '',
      password: '',
      full_name: u.full_name || '',
      full_name_ar: u.full_name_ar || '',
      full_name_en: u.full_name_en || '',
      role: u.role || 'employee',
      mobile: u.mobile || '',
      national_id: u.national_id || u.id_number || '',
      id_expiry_date: u.id_expiry_date || '',
      residence_expiry: u.residence_expiry || '',
      passport_expiry: u.passport_expiry || '',
      birth_date: u.birth_date || '',
      age: Number(u.age ?? 25),
      address: u.address || '',
      qualification: u.qualification || '',
      emergency_contact_phone: u.emergency_contact_phone || '',
      emergency_contact_relation: u.emergency_contact_relation || '',
      military_status: u.military_status || 'not_applicable',

      job_title: u.job_title || '',
      department_id: u.department_id || '',
      manager_id: u.manager_id || '',
      hire_date: u.hire_date || '',
      contract_type: u.contract_type || 'Full-Time',
      probation_period: Number(u.probation_period ?? 3),
      probation_end_date: u.probation_end_date || '',
      contract_end_date: u.contract_end_date || '',
      annual_leave_allowance: u.annual_leave_allowance ?? '',
      casual_leave_allowance: u.casual_leave_allowance ?? '',
      sick_leave_allowance: u.sick_leave_allowance ?? '',
      shift_id: u.shift_id || '',
      is_remote: !!u.is_remote,
      is_flexible: !!u.is_flexible,
      required_daily_hours: Number(u.required_daily_hours ?? 8),

      basic_salary: Number(u.basic_salary ?? 6000),
      commission_rate: Number(u.commission_rate ?? 5),
      income_tax_rate: Number(u.income_tax_rate ?? 0),
      social_insurance: Number(u.social_insurance ?? 0),
      health_insurance: Number(u.health_insurance ?? 0),
      insurance_number: u.insurance_number || '',
      payout_method: (u.payout_method as PayoutMethod) || 'cash',
      bank_name: u.bank_name || '',
      bank_account_number: u.bank_account_number || '',
      iban: u.iban || '',
      wallet_phone_number: u.wallet_phone_number || '',
      instapay_handle: u.instapay_handle || '',
      fawry_mobile_number: u.fawry_mobile_number || '',

      national_id_front_url: u.national_id_front_url || null,
      national_id_back_url: u.national_id_back_url || null,
      criminal_record_url: u.criminal_record_url || null,
      graduation_cert_url: u.graduation_cert_url || u.qualification_url || null,
      military_cert_url: u.military_cert_url || null,
      insurance_print_url: u.insurance_print_url || null,
    });
    setIsModalOpen(true);
  };

  // Open Create Modal
  const handleCreate = () => {
    if (seatStatus && !seatStatus.goodStanding) {
      setMsg({
        text: isRtl
          ? 'الاشتراك غير سارٍ حالياً. يرجى تجديد الاشتراك لإضافة موظفين جدد (تعديل الموظفين الحاليين متاح بالكامل).'
          : 'Subscription is not in good standing. Renew your subscription to add new employees (editing existing employees remains available).',
        error: true,
      });
      return;
    }
    if (seatStatus && seatStatus.max !== null && seatStatus.used >= seatStatus.max) {
      setMsg({
        text: isRtl
          ? `تم الوصول للحد الأقصى للمقاعد المتاحة (${seatStatus.used} من ${seatStatus.max}). يرجى ترقية الباقة أو إضافة مقاعد إضافية.`
          : `Seat limit reached (${seatStatus.used} / ${seatStatus.max} seats). Upgrade your plan or add extra seats to add more employees.`,
        error: true,
      });
      return;
    }
    setModalMode('create');
    setActiveModalTab('identity');
    setMsg(null);
    setCreatedCredentials(null);
    setCopySuccess(false);
    setShowPassword(false);
    setFormData(emptyForm);
    setIsModalOpen(true);
  };

  // Save Modal (Create / Update)
  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser?.tenant_id) return;

    setSaving(true);
    setMsg(null);

    try {
      const payload: Partial<UserProfile> = {
        tenant_id: currentUser.tenant_id,
        full_name: formData.full_name.trim() || formData.full_name_ar || formData.full_name_en,
        full_name_ar: formData.full_name_ar.trim() || null,
        full_name_en: formData.full_name_en.trim() || null,
        role: formData.role,
        mobile: formData.mobile.trim() || null,
        national_id: formData.national_id.trim() || null,
        id_number: formData.national_id.trim() || null,
        id_expiry_date: formData.id_expiry_date || null,
        residence_expiry: formData.residence_expiry || null,
        passport_expiry: formData.passport_expiry || null,
        birth_date: formData.birth_date || null,
        age: Number(formData.age || 25),
        address: formData.address.trim() || null,
        qualification: formData.qualification.trim() || null,
        emergency_contact_phone: formData.emergency_contact_phone.trim() || null,
        emergency_contact_relation: formData.emergency_contact_relation.trim() || null,
        military_status: formData.military_status || 'not_applicable',

        job_title: formData.job_title.trim() || null,
        department_id: formData.department_id || null,
        manager_id: formData.manager_id || null,
        hire_date: formData.hire_date || null,
        contract_type: formData.contract_type || 'Full-Time',
        probation_period: Number(formData.probation_period ?? 3),
        probation_end_date: formData.probation_end_date || null,
        contract_end_date: formData.contract_end_date || null,
        annual_leave_allowance:
          formData.annual_leave_allowance === '' ? null : Number(formData.annual_leave_allowance),
        casual_leave_allowance:
          formData.casual_leave_allowance === '' ? null : Number(formData.casual_leave_allowance),
        sick_leave_allowance:
          formData.sick_leave_allowance === '' ? null : Number(formData.sick_leave_allowance),
        shift_id: formData.shift_id || null,
        is_remote: formData.is_remote,
        is_flexible: formData.is_flexible,
        required_daily_hours: Number(formData.required_daily_hours ?? 8),

        basic_salary: Number(formData.basic_salary ?? 0),
        commission_rate: Number(formData.commission_rate ?? 0),
        income_tax_rate: Number(formData.income_tax_rate ?? 0),
        social_insurance: Number(formData.social_insurance ?? 0),
        health_insurance: Number(formData.health_insurance ?? 0),
        insurance_number: formData.insurance_number.trim() || null,
        payout_method: formData.payout_method || 'cash',
        bank_name: formData.bank_name.trim() || null,
        bank_account_number: formData.bank_account_number.trim() || null,
        iban: formData.iban.trim() || null,
        wallet_phone_number: formData.wallet_phone_number.trim() || null,
        instapay_handle: formData.instapay_handle.trim() || null,
        fawry_mobile_number: formData.fawry_mobile_number.trim() || null,

        national_id_front_url: canonicalEmployeeDocumentRef(formData.national_id_front_url),
        national_id_back_url: canonicalEmployeeDocumentRef(formData.national_id_back_url),
        criminal_record_url: canonicalEmployeeDocumentRef(formData.criminal_record_url),
        graduation_cert_url: canonicalEmployeeDocumentRef(formData.graduation_cert_url),
        military_cert_url: canonicalEmployeeDocumentRef(formData.military_cert_url),
        insurance_print_url: canonicalEmployeeDocumentRef(formData.insurance_print_url),
      };

      const targetUser = users.find((u) => u.id === formData.id);
      const isPromotingToSuperAdmin = payload.role === 'super_admin' && (!targetUser || targetUser.role !== 'super_admin');
      if (isPromotingToSuperAdmin) {
        if (!isSuperAdmin) {
          setMsg({
            text: isRtl
              ? 'خطأ أمني: فقط المسؤول الرئيسي (Super Admin) يمكنه تعيين أو ترقية مستخدمين لهذا الدور.'
              : 'Security Error: Only an active Super Admin can assign or promote users to Super Admin.',
            error: true,
          });
          setSaving(false);
          return;
        }

        const confirmText = isRtl
          ? `تحذير أمني: هل أنت متأكد من تعيين "${payload.full_name}" كمسؤول رئيسي (Super Admin)؟\nهذا سيمنحه صلاحيات كاملة لإدارة المؤسسة، الاشتراكات، وحسابات المشرفين.`
          : `Security Confirmation: Are you sure you want to assign "${payload.full_name}" as Super Admin?\nThis will grant them full administrative access over company settings, billing, and user management.`;
        if (!window.confirm(confirmText)) {
          setSaving(false);
          return;
        }
      }

      if (modalMode === 'create') {
        if (maxEmployees !== null && users.length >= maxEmployees) {
          setMsg({
            text: isRtl
              ? `تم الوصول للحد الأقصى للمقاعد المتاحة (${users.length} / ${maxEmployees}). يرجى ترقية الباقة لإضافة موظفين جدد. / Seat limit reached (${users.length}/${maxEmployees} seats). Please upgrade your subscription.`
              : `Seat limit reached (${users.length}/${maxEmployees} seats). Upgrade your subscription to add more employees. / تم الوصول للحد الأقصى للمقاعد المتاحة.`,
            error: true,
          });
          setSaving(false);
          return;
        }
        if (!formData.email.trim() || !formData.email.includes('@')) {
          setMsg({
            text: isRtl ? 'يرجى إدخال بريد إلكتروني صالح للموظف' : 'Please provide a valid work email for the employee',
            error: true,
          });
          setSaving(false);
          return;
        }
        if (!formData.password || formData.password.trim().length < 8) {
          setMsg({
            text: isRtl
              ? 'كلمة المرور يجب ألا تقل عن 8 خانات / Password must be at least 8 characters long'
              : 'Password must be at least 8 characters long / يجب ألا تقل كلمة المرور عن 8 خانات',
            error: true,
          });
          setSaving(false);
          return;
        }
      } else if (formData.password && formData.password.trim().length > 0 && formData.password.trim().length < 8) {
        setMsg({
          text: isRtl
            ? 'كلمة المرور الجديدة يجب ألا تقل عن 8 خانات / New password must be at least 8 characters long'
            : 'New password must be at least 8 characters long / يجب ألا تقل كلمة المرور الجديدة عن 8 خانات',
          error: true,
        });
        setSaving(false);
        return;
      }

      // Remove tenant_id from p_profile_data: backend derives tenant_id strictly from caller
      const { tenant_id: _ignoredTenantId, ...safeProfileData } = payload;

      // Provision user with auth credentials and profile atomically
      const { data: provData, error: provErr } = await supabase.rpc('admin_provision_employee', {
        p_email: formData.email.trim(),
        p_password: formData.password && formData.password.trim() ? formData.password.trim() : null,
        p_full_name: payload.full_name,
        p_role: payload.role || 'employee',
        p_user_id: modalMode === 'edit' ? formData.id : null,
        p_profile_data: safeProfileData,
      });

      if (provErr) throw provErr;
      if (!provData || !provData.success) {
        throw new Error(provData?.error || 'Failed to save employee profile and account');
      }

      const assignedUserId = provData.user_id;

      if (assignedUserId && isSuperAdmin) {
        const { error: expiryErr } = await supabase
          .from('users')
          .update({
            residence_expiry: formData.residence_expiry || null,
            passport_expiry: formData.passport_expiry || null,
          })
          .eq('id', assignedUserId);
        if (expiryErr) {
          console.warn('Could not persist residence/passport expiry dates:', expiryErr);
        }
      }

      if (isPromotingToSuperAdmin) {
        logAuditAction(supabase, {
          tenant_id: currentUser.tenant_id,
          actor_id: currentUser.id,
          action_type: 'PROMOTE_TO_SUPER_ADMIN',
          entity_name: 'users',
          entity_id: assignedUserId,
          details: {
            target_user_name: payload.full_name,
            previous_role: targetUser?.role || 'none',
            new_role: 'super_admin',
          },
        });
      }

      logAuditAction(supabase, {
        tenant_id: currentUser.tenant_id,
        actor_id: currentUser.id,
        action_type: modalMode === 'edit' ? 'UPDATE_EMPLOYEE_PROFILE' : 'CREATE_EMPLOYEE_PROFILE',
        entity_name: 'users',
        entity_id: assignedUserId,
        details: { full_name: payload.full_name, email: formData.email.trim() },
      });

      if (modalMode === 'create') {
        setCreatedCredentials({
          name: payload.full_name || '',
          email: provData.email || formData.email.trim(),
          password: formData.password || '',
          role: payload.role || 'employee',
        });
        setMsg({
          text: isRtl
            ? 'تم إنشاء حساب الموظف وبيانات تسجيل الدخول بنجاح!'
            : 'Employee profile & login account created successfully!',
          error: false,
        });
      } else {
        setMsg({
          text: isRtl ? 'تم تحديث بيانات الموظف بنجاح!' : 'Employee profile updated successfully!',
          error: false,
        });
        setTimeout(() => {
          setIsModalOpen(false);
        }, 900);
      }

      await loadData();
    } catch (err: unknown) {
      console.error('Error saving employee profile:', err);
      let errMsg = 'Save operation failed';
      if (err instanceof Error) {
        errMsg = err.message;
      } else if (err && typeof err === 'object') {
        const obj = err as Record<string, unknown>;
        errMsg = (obj.message as string) || (obj.error as string) || (obj.details as string) || JSON.stringify(err);
      }
      setMsg({ text: errMsg, error: true });
    } finally {
      setSaving(false);
    }
  };

  // Export CSV
  const handleExportCSV = () => {
    const exportRows = filteredUsers.map((u) => ({
      'Full Name': u.full_name,
      'Name (AR)': u.full_name_ar || '',
      'Name (EN)': u.full_name_en || '',
      Role: u.role,
      'National ID': u.national_id || u.id_number || '',
      Mobile: u.mobile || '',
      Department: u.department?.name || 'Unassigned',
      'Job Title': u.job_title || '',
      'Basic Salary (EGP)': isSuperAdmin ? u.basic_salary : '***',
      'Payout Method': u.payout_method || 'cash',
      'Bank / IBAN / Wallet':
        u.payout_method === 'bank_transfer'
          ? `${u.bank_name || ''} - ${u.iban || u.bank_account_number || ''}`
          : u.payout_method === 'instapay'
          ? u.instapay_handle || ''
          : u.payout_method === 'e_wallet'
          ? u.wallet_phone_number || ''
          : u.payout_method === 'fawry'
          ? u.fawry_mobile_number || ''
          : 'Cash',
      'Shift Assigned': u.shift?.name || 'Default',
      'Remote Status': u.is_remote ? 'Remote' : 'Onsite',
      'Contract Type': u.contract_type || 'Full-Time',
      'Docs Uploaded': `${countDocs(u)}/6`,
    }));

    exportToCSV(exportRows, `HumAi_Employee_Directory_${new Date().toISOString().split('T')[0]}`);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-(--bg) flex items-center justify-center text-slate-400 text-xs font-bold">
        <RefreshCw className="w-5 h-5 animate-spin text-emerald-600 me-2" />
        Loading employee directory & MENA HR records...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-(--bg) text-slate-900 dark:text-slate-100 flex flex-col font-sans pb-16 md:pb-8 overflow-x-hidden">
      <Navbar user={currentUser} activeRoleView={isSuperAdmin ? 'super_admin' : 'manager'} />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 lg:px-8 py-8 space-y-6">
        {/* Page Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-950 dark:text-white flex items-center gap-2.5">
              <Users className="w-6 h-6 text-emerald-600 dark:text-emerald-400" />
              {isRtl ? 'دليل وسجل الموظفين الشامل' : 'Complete Employee Directory'}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {isRtl
                ? 'إدارة الملفات الشخصية، قنوات صرف الرواتب (إنستاباي / بنك / محافظ)، العقود، وخزينة المستندات'
                : 'Manage full Egyptian/MENA profiles, payout channels (InstaPay/IBAN/Wallets), contracts & document vaults'}
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleExportCSV}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 px-3.5 py-2.5 rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>{isRtl ? 'تصدير CSV' : 'Export CSV'}</span>
            </button>

            {isSuperAdmin && (
              <button
                type="button"
                onClick={handleCreate}
                className="gradient-btn px-4 py-2.5 rounded-xl text-xs font-bold text-white shadow-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{isRtl ? 'إضافة موظف جديد' : 'Add Employee'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Plan Tier & Seat Usage Status Card */}
        {isSuperAdmin && currentUser?.tenant_id && (
          <TenantSeatStatusCard
            tenantId={currentUser.tenant_id}
            compact
            onStatusLoaded={(nextStatus) => {
              setSeatStatus(nextStatus);
              if (nextStatus.max !== null) {
                setMaxEmployees(nextStatus.max);
              }
            }}
          />
        )}

        {isSuperAdmin && (
          isPlanFeatureAllowed(planTier, 'expiry_alerts') ? (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setShowExpiryPanel((prev) => !prev)}
                className="text-[11px] font-bold text-slate-500 hover:text-emerald-700"
              >
                {showExpiryPanel
                  ? isRtl
                    ? 'إخفاء تنبيهات الانتهاء'
                    : 'Hide expiry alerts'
                  : isRtl
                  ? 'عرض تنبيهات الانتهاء'
                  : 'Show expiry alerts'}
              </button>
              {showExpiryPanel && (
                <ExpiryAlertsPanel items={collectTenantExpiries(users)} isRtl={isRtl} />
              )}
            </div>
          ) : (
            <PlanUpgradePrompt feature="expiry_alerts" planTier={planTier} isRtl={isRtl} />
          )
        )}

        {msg && !isModalOpen && (
          <div
            className={`p-3.5 rounded-2xl border text-xs flex items-center justify-between gap-2 ${
              msg.error
                ? 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
                : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
            }`}
          >
            <div className="flex items-center gap-2">
              {msg.error ? (
                <AlertCircle className="w-4 h-4 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              <span className="font-bold">{msg.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setMsg(null)}
              aria-label={isRtl ? 'إغلاق' : 'Close'}
              className="p-1 opacity-70 hover:opacity-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Quick Stats Metric Ribbon */}
        {/* Quick Stats Metric Ribbon: Key Operational HR Indicators */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
          {/* Card 1: Total Headcount */}
          <div className="cleariq-card p-4 cleariq-card-hover flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center shrink-0">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] font-bold text-slate-500 block uppercase">
                {isRtl ? 'إجمالي الموظفين' : 'Total Headcount'}
              </span>
              <span className="text-lg font-black text-slate-950 dark:text-white font-sans">
                {users.length}
                {maxEmployees !== null ? (
                  <span className="text-xs font-bold text-slate-400"> / {maxEmployees}</span>
                ) : null}
              </span>
              <span className="text-[10px] text-slate-400 block">
                {maxEmployees !== null
                  ? isRtl
                    ? 'المقاعد المستخدمة من الباقة'
                    : 'Active seats of plan quota'
                  : isRtl
                  ? 'مسجلين بالنظام'
                  : 'Registered staff'}
              </span>
            </div>
          </div>

          {/* Card 2: Active on Duty Today */}
          <div className="cleariq-card p-4 cleariq-card-hover flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-teal-50 text-teal-600 dark:bg-teal-950/40 dark:text-teal-400 border border-teal-200 dark:border-teal-800 flex items-center justify-center shrink-0">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] font-bold text-slate-500 block uppercase">
                {isRtl ? 'الحاضرون اليوم' : 'Active On Duty'}
              </span>
              <span className="text-lg font-black text-slate-950 dark:text-white font-sans">
                {todayPresentCount}
              </span>
              <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold block">
                {users.length > 0 ? Math.round((todayPresentCount / users.length) * 100) : 0}% {isRtl ? 'نسبة الحضور' : 'attendance'}
              </span>
            </div>
          </div>

          {/* Card 3: On Leave / Excused */}
          <div className="cleariq-card p-4 cleariq-card-hover flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/40 dark:text-indigo-400 border border-indigo-200 dark:border-indigo-800 flex items-center justify-center shrink-0">
              <Calendar className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] font-bold text-slate-500 block uppercase">
                {isRtl ? 'في إجازة / تصريح' : 'On Leave / Excused'}
              </span>
              <span className="text-lg font-black text-slate-950 dark:text-white font-sans">
                {todayLeaveCount}
              </span>
              <span className="text-[10px] text-slate-400 block">
                {isRtl ? 'إجازات معتمدة سارية' : 'Approved today'}
              </span>
            </div>
          </div>

          {/* Card 4: Incomplete Employee Document Vaults */}
          <div className="cleariq-card p-4 cleariq-card-hover flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-950/40 dark:text-amber-400 border border-amber-200 dark:border-amber-800 flex items-center justify-center shrink-0">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <span className="text-[10px] font-bold text-slate-500 block uppercase">
                {isRtl ? 'ملفات غير مكتملة' : 'Incomplete Vaults'}
              </span>
              <span className="text-lg font-black text-slate-950 dark:text-white font-sans">
                {users.filter((u) => countDocs(u) < 6).length}
              </span>
              <span className="text-[10px] text-amber-600 dark:text-amber-400 font-bold block">
                {users.filter((u) => countDocs(u) < 6).length > 0
                  ? (isRtl ? 'يحتاج استكمال مستندات' : 'Requires documents')
                  : (isRtl ? 'جميع الملفات مكتملة' : 'All files complete')}
              </span>
            </div>
          </div>
        </div>

        {/* Filter & Search Bar */}
        <div className="cleariq-card p-4 cleariq-card-hover space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            {/* Search Input */}
            <div className="lg:col-span-2 relative">
              <Search className="w-4 h-4 text-slate-400 absolute start-3 top-3" />
              <input
                type="text"
                placeholder={
                  isRtl
                    ? 'بحث بالاسم، الرقم القومي، الهاتف، القسم...'
                    : 'Search by Name, National ID, Phone, Dept...'
                }
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl ps-9 pe-3 py-2 text-xs font-bold text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
            </div>

            {/* Dept Filter */}
            <div>
              <select
                value={filterDept}
                onChange={(e) => {
                  setFilterDept(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none cursor-pointer"
              >
                <option value="all">{isRtl ? 'جميع الأقسام' : 'All Departments'}</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Payout Filter */}
            <div>
              <select
                value={filterPayout}
                onChange={(e) => {
                  setFilterPayout(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none cursor-pointer"
              >
                <option value="all">{isRtl ? 'جميع قنوات الصرف' : 'All Payout Methods'}</option>
                {PAYOUT_METHODS.map((p) => (
                  <option key={p.value} value={p.value}>
                    {isRtl ? p.labelAr : p.labelEn}
                  </option>
                ))}
              </select>
            </div>

            {/* Contract Type Filter */}
            <div>
              <select
                value={filterContract}
                onChange={(e) => {
                  setFilterContract(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none cursor-pointer"
              >
                <option value="all">{isRtl ? 'جميع أنواع العقود' : 'All Contract Types'}</option>
                {CONTRACT_TYPES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <select
                value={filterExpiry}
                onChange={(e) => {
                  setFilterExpiry(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 dark:text-slate-100 focus:outline-none cursor-pointer"
              >
                <option value="all">{isRtl ? 'كل حالات الانتهاء' : 'All expiry statuses'}</option>
                <option value="any">{isRtl ? 'أي تنبيه انتهاء' : 'Any upcoming/expired'}</option>
                <option value="expired">{isRtl ? 'منتهٍ' : 'Expired'}</option>
                <option value="critical_14d">{isRtl ? 'خلال 14 يوماً' : 'Within 14 days'}</option>
                <option value="warning_30d">{isRtl ? 'خلال 30 يوماً' : 'Within 30 days'}</option>
              </select>
            </div>
          </div>
        </div>

        {/* Directory Table */}
        <div className="cleariq-card overflow-hidden cleariq-card-hover">
          <div className="overflow-x-auto">
            <table className="w-full text-start text-xs">
              <thead className="bg-slate-100 dark:bg-slate-800/80 text-slate-950 dark:text-slate-100 font-semibold uppercase text-[10px] tracking-wider border-b border-slate-200 dark:border-slate-700">
                <tr>
                  <th className="py-3.5 px-4 dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{isRtl ? 'الموظف' : 'Employee'}</th>
                  <th className="py-3.5 px-4 dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{isRtl ? 'الرقم القومي والاتصال' : 'National ID & Mobile'}</th>
                  <th className="py-3.5 px-4 dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{isRtl ? 'الدور والدوام' : 'Role & Work Mode'}</th>
                  <th className="py-3.5 px-4 dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{isRtl ? 'قناة صرف الراتب' : 'Payout Channel'}</th>
                  <th className="py-3.5 px-4 dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{isRtl ? 'المستندات' : 'Vault Docs'}</th>
                  <th className="py-3.5 px-4 text-end dark:bg-slate-800/50 dark:text-slate-400 dark:border-slate-800">{isRtl ? 'الإجراءات' : 'Actions'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-sans">
                {paginatedUsers.map((u) => {
                  const docCount = countDocs(u);
                  return (
                    <tr
                      key={u.id}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      {/* Employee Info */}
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-3">
                          <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 font-extrabold flex items-center justify-center shrink-0">
                            {u.full_name?.charAt(0) || 'U'}
                          </div>
                          <div>
                            <span className="font-extrabold text-slate-950 dark:text-white block">
                              {u.full_name}
                            </span>
                            <span className="text-[10px] text-slate-500 dark:text-slate-400 block">
                              {u.job_title || 'Staff'} • {u.department?.name || 'Operations'}
                            </span>
                            {u.email && (
                              <span className="text-[10px] text-slate-400 dark:text-slate-500 flex items-center gap-1 font-mono mt-0.5">
                                <Mail className="w-2.5 h-2.5 text-slate-400" />
                                {u.email}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* National ID & Contact */}
                      <td className="py-3 px-4">
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100 block">
                          {u.national_id || u.id_number || '--'}
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 flex items-center gap-1 mt-0.5">
                          <Phone className="w-3 h-3 text-slate-400" />
                          {u.mobile || 'No mobile'}
                        </span>
                      </td>

                      {/* Role & Mode */}
                      <td className="py-3 px-4">
                        <div className="flex flex-col gap-1 items-start">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                              u.role === 'super_admin'
                                ? 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-950/40 dark:text-purple-400'
                                : u.role === 'manager'
                                ? 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-400'
                                : 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-800'
                            }`}
                          >
                            {u.role}
                          </span>
                          <span className="text-[10px] text-slate-500 dark:text-slate-400">
                            {u.is_remote
                              ? 'Remote'
                              : u.shift?.name
                              ? u.shift.name
                              : 'Standard 9-5'}
                          </span>
                        </div>
                      </td>

                      {/* Payout Channel */}
                      <td className="py-3 px-4">
                        <div className="flex flex-col gap-0.5">
                          {isSuperAdmin ? (
                            <span className="font-bold text-emerald-600 dark:text-emerald-400 font-sans">
                              {formatUiNumber(Number(u.basic_salary ?? 0), isRtl)} EGP
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold text-slate-400 font-mono">
                              *** EGP
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-600 dark:text-slate-400 capitalize">
                            {u.payout_method === 'bank_transfer' && (
                              <CreditCard className="w-3 h-3 text-blue-500" />
                            )}
                            {u.payout_method === 'instapay' && (
                              <Send className="w-3 h-3 text-emerald-500" />
                            )}
                            {u.payout_method === 'e_wallet' && (
                              <Wallet className="w-3 h-3 text-purple-500" />
                            )}
                            {u.payout_method === 'fawry' && (
                              <Zap className="w-3 h-3 text-amber-500" />
                            )}
                            {u.payout_method === 'fawry'
                              ? u.fawry_mobile_number
                                ? `Fawry (${u.fawry_mobile_number})`
                                : 'Fawry'
                              : u.payout_method || 'cash'}
                          </span>
                        </div>
                      </td>

                      {/* Document Vault Status */}
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                            docCount >= 4
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-800'
                              : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-800'
                          }`}
                        >
                          <FileText className="w-3 h-3" />
                          {docCount}/6 {isRtl ? 'ملفات' : 'Docs'}
                        </span>
                      </td>

                      {/* Actions */}
                      <td className="py-3 px-4 text-end">
                        <div className="flex items-center justify-end gap-1.5">
                          {isSuperAdmin && u.email && (
                            <button
                              type="button"
                              onClick={() =>
                                copyCredentialsToClipboard({
                                  name: u.full_name || '',
                                  email: u.email || '',
                                  role: u.role || 'employee',
                                })
                              }
                              className="p-1.5 text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-950/40 rounded-lg border border-blue-200 dark:border-blue-800 cursor-pointer inline-flex items-center gap-1 text-xs font-bold"
                              title={isRtl ? 'نسخ بيانات الحساب للدخول' : 'Copy Login Details'}
                            >
                              <KeyRound className="w-3.5 h-3.5" />
                              <span className="hidden lg:inline text-[10px]">
                                {isRtl ? 'بيانات الدخول' : 'Credentials'}
                              </span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleEdit(u)}
                            className="p-1.5 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 rounded-lg border border-emerald-200 dark:border-emerald-800 cursor-pointer inline-flex items-center gap-1 text-xs font-bold"
                            title="View / Edit Profile"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">
                              {isSuperAdmin ? (isRtl ? 'تعديل' : 'Edit') : isRtl ? 'عرض' : 'View'}
                            </span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {paginatedUsers.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400 text-xs font-bold">
                      {isRtl ? 'لا يوجد موظفون مطابقون لخيارات البحث.' : 'No matching employees found.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Controls */}
          <div className="p-4 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-slate-500 dark:text-slate-400">
                {isRtl ? 'عرض:' : 'Show:'}
              </span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs font-bold text-slate-900 dark:text-slate-100 cursor-pointer focus:outline-none"
              >
                <option value={10}>10</option>
                <option value={25}>25</option>
                <option value={50}>50</option>
              </select>
              <span className="text-slate-500 dark:text-slate-400">
                {isRtl
                  ? `إجمالي ${filteredUsers.length} موظف`
                  : `Total ${filteredUsers.length} records`}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={currentPage === 1}
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="px-3 py-1 font-bold text-slate-900 dark:text-slate-100">
                {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* ═══════════════════════════════════════════════════════════════
            COMPREHENSIVE EMPLOYEE PROFILE MODAL (4 TABS)
            ═══════════════════════════════════════════════════════════════ */}
        {isModalOpen && (
          <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
            <div className="cleariq-card w-full max-w-4xl max-h-[92vh] sm:max-h-[90vh] flex flex-col overflow-hidden shadow-2xl animate-in">
              {/* Modal Header */}
              <div className="flex justify-between items-center px-4 sm:px-6 py-3 sm:py-4 border-b border-slate-200 dark:border-slate-800 shrink-0 gap-2">
                <div className="min-w-0">
                  <h3 className="font-extrabold text-sm sm:text-base text-slate-950 dark:text-white flex items-center gap-2 truncate">
                    <Briefcase className="w-4 h-4 sm:w-5 sm:h-5 text-emerald-600 shrink-0" />
                    <span className="truncate">
                      {modalMode === 'create'
                        ? isRtl
                          ? 'إضافة موظف جديد'
                          : 'Register New Employee'
                        : isRtl
                        ? `ملف الموظف: ${formData.full_name}`
                        : `Employee Profile: ${formData.full_name}`}
                    </span>
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-1 sm:line-clamp-none">
                    {isRtl
                      ? 'البيانات الشخصية، العمليات، الحسابات البنكية ومحفظة المستندات'
                      : 'Egyptian/MENA HR credentials, payout channels & document vault'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Tab Selector: 2x2 grid on mobile so all tabs (including Document Vault) stay visible on every phone, horizontal tabs on desktop */}
              <div className="grid grid-cols-2 sm:flex sm:flex-wrap lg:flex-nowrap border-b border-slate-200 dark:border-slate-800 p-2.5 sm:p-0 sm:px-6 bg-slate-50/50 dark:bg-slate-900/50 gap-1.5 sm:gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveModalTab('identity')}
                  className={`py-2 sm:py-3 px-2.5 sm:px-3.5 text-[11px] sm:text-xs font-bold rounded-xl sm:rounded-none border sm:border-0 sm:border-b-2 transition-all cursor-pointer flex items-center justify-center sm:justify-start gap-1.5 text-center sm:text-start whitespace-nowrap ${
                    activeModalTab === 'identity'
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500/40 sm:bg-transparent sm:border-emerald-600 text-emerald-700 dark:text-emerald-400'
                      : 'bg-white/60 dark:bg-slate-800/40 border-slate-200/70 dark:border-slate-700/60 sm:bg-transparent sm:border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <UserCheck className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                  <span className="truncate">{isRtl ? 'البيانات الشخصية والهوية' : '1. Identity & Bio'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveModalTab('job')}
                  className={`py-2 sm:py-3 px-2.5 sm:px-3.5 text-[11px] sm:text-xs font-bold rounded-xl sm:rounded-none border sm:border-0 sm:border-b-2 transition-all cursor-pointer flex items-center justify-center sm:justify-start gap-1.5 text-center sm:text-start whitespace-nowrap ${
                    activeModalTab === 'job'
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500/40 sm:bg-transparent sm:border-emerald-600 text-emerald-700 dark:text-emerald-400'
                      : 'bg-white/60 dark:bg-slate-800/40 border-slate-200/70 dark:border-slate-700/60 sm:bg-transparent sm:border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                  <span className="truncate">{isRtl ? 'الوظيفة ومواعيد العمل' : '2. Job & Work Shift'}</span>
                </button>

                {isSuperAdmin && (
                  <button
                    type="button"
                    onClick={() => setActiveModalTab('financials')}
                    className={`py-2 sm:py-3 px-2.5 sm:px-3.5 text-[11px] sm:text-xs font-bold rounded-xl sm:rounded-none border sm:border-0 sm:border-b-2 transition-all cursor-pointer flex items-center justify-center sm:justify-start gap-1.5 text-center sm:text-start whitespace-nowrap ${
                      activeModalTab === 'financials'
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500/40 sm:bg-transparent sm:border-emerald-600 text-emerald-700 dark:text-emerald-400'
                        : 'bg-white/60 dark:bg-slate-800/40 border-slate-200/70 dark:border-slate-700/60 sm:bg-transparent sm:border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                    }`}
                  >
                    <DollarSign className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                    <span className="truncate">{isRtl ? 'الراتب وقنوات الصرف' : '3. Financials & Payout'}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setActiveModalTab('vault')}
                  className={`py-2 sm:py-3 px-2.5 sm:px-3.5 text-[11px] sm:text-xs font-bold rounded-xl sm:rounded-none border sm:border-0 sm:border-b-2 transition-all cursor-pointer flex items-center justify-center sm:justify-start gap-1.5 text-center sm:text-start whitespace-nowrap ${
                    !isSuperAdmin ? 'col-span-2 sm:col-span-1' : ''
                  } ${
                    activeModalTab === 'vault'
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-500/40 sm:bg-transparent sm:border-emerald-600 text-emerald-700 dark:text-emerald-400'
                      : 'bg-white/60 dark:bg-slate-800/40 border-slate-200/70 dark:border-slate-700/60 sm:bg-transparent sm:border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
                  <span className="truncate">{isRtl ? 'خزينة المستندات' : '4. Document Vault'}</span>
                </button>
              </div>

              {/* Messages */}
              {msg && (
                <div className="px-6 pt-3">
                  <div
                    className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                      msg.error
                        ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
                        : 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                    }`}
                  >
                    {msg.error ? <AlertCircle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
                    <span className="font-bold">{msg.text}</span>
                  </div>
                </div>
              )}

              {/* Modal Body / Form */}
              <form onSubmit={handleSave} className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-6">
                {/* ─── TAB 1: IDENTITY & BIO ────────────────────────────── */}
                {activeModalTab === 'identity' && (
                  <div className="space-y-4 animate-in">
                    {/* Created Credentials banner if newly created */}
                    {createdCredentials && (
                      <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200 space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <KeyRound className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                            <span className="font-extrabold text-sm">
                              {isRtl ? 'تم إنشاء بيانات الدخول للموظف بنجاح' : 'Employee Login Credentials Created'}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => copyCredentialsToClipboard(createdCredentials)}
                            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-sm transition-all"
                          >
                            {copySuccess ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                            {copySuccess
                              ? (isRtl ? 'تم النسخ!' : 'Copied!')
                              : (isRtl ? 'نسخ بيانات الدخول' : 'Copy Credentials')}
                          </button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs bg-white/80 dark:bg-slate-900/70 p-3 rounded-xl border border-emerald-100 dark:border-emerald-900/50 font-mono">
                          <div>
                            <span className="text-slate-500 dark:text-slate-400 font-sans">{isRtl ? 'البريد الإلكتروني: ' : 'Email: '}</span>
                            <span className="font-bold text-slate-900 dark:text-slate-100">{createdCredentials.email}</span>
                          </div>
                          <div>
                            <span className="text-slate-500 dark:text-slate-400 font-sans">{isRtl ? 'كلمة المرور: ' : 'Password: '}</span>
                            <span className="font-bold text-slate-900 dark:text-slate-100">{createdCredentials.password || '••••••••'}</span>
                          </div>
                        </div>
                        <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                          {isRtl
                            ? '💡 يمكنك الآن نسخ هذه البيانات وإرسالها للموظف عبر واتساب أو البريد الإلكتروني لتسجيل الدخول.'
                            : '💡 You can now copy these credentials and share them with the employee via WhatsApp or email.'}
                        </p>
                      </div>
                    )}

                    {/* Account & Login Credentials Box */}
                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Lock className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                          <h4 className="font-extrabold text-xs text-slate-950 dark:text-white uppercase tracking-wider">
                            {isRtl ? 'بيانات الحساب وتسجيل الدخول' : 'Account & Login Credentials'}
                          </h4>
                        </div>
                        {isSuperAdmin && (
                          <button
                            type="button"
                            onClick={generateRandomPassword}
                            className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <KeyRound className="w-3 h-3" />
                            {isRtl ? 'توليد كلمة سر قوية تلقائياً' : 'Generate Strong Password'}
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                            {isRtl ? 'البريد الإلكتروني للعمل (اسم المستخدم):' : 'Work Email (Username):'} *
                          </label>
                          <div className="relative">
                            <input
                              type="email"
                              required
                              value={formData.email}
                              onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                              placeholder="employee@company.com"
                              className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 ps-9 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                            />
                            <Mail className="w-4 h-4 text-slate-400 absolute start-3 top-2.5 pointer-events-none" />
                          </div>
                          <span className="text-[10px] text-slate-400 mt-1 block">
                            {isRtl ? 'يُستخدم هذا البريد لتسجيل دخول الموظف للنظام.' : 'Used for employee authentication into the portal.'}
                          </span>
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                            {modalMode === 'create'
                              ? (isRtl ? 'كلمة المرور الابتدائية:' : 'Initial Password:') + ' *'
                              : (isRtl ? 'تعيين كلمة مرور جديدة:' : 'New Password (Optional):')}
                          </label>
                          <div className="relative">
                            <input
                              type={showPassword ? 'text' : 'password'}
                              minLength={modalMode === 'create' || formData.password ? 8 : undefined}
                              value={formData.password}
                              onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                              placeholder={
                                modalMode === 'create'
                                  ? '••••••••'
                                  : isRtl
                                  ? 'اتركها فارغة للإبقاء على الحالية'
                                  : 'Leave blank to keep current'
                              }
                              className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 pe-9 text-xs font-bold text-slate-950 dark:text-white focus:outline-none font-mono"
                            />
                            <button
                              type="button"
                              onClick={() => setShowPassword(!showPassword)}
                              className="absolute end-2.5 top-2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                            >
                              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                            </button>
                          </div>
                          <span className="text-[10px] text-slate-400 mt-1 block">
                            {modalMode === 'create'
                              ? (isRtl ? 'يجب ألا تقل عن 8 خانات.' : 'Must be at least 8 characters.')
                              : (isRtl ? 'أدخل كلمة مرور جديدة (8 خانات على الأقل) فقط إذا أردت تغييرها.' : 'Only enter (min 8 chars) if resetting user password.')}
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'الاسم بالكامل (رسمي):' : 'Full Name (Official):'} *
                        </label>
                        <input
                          type="text"
                          required
                          value={formData.full_name}
                          onChange={(e) => setFormData({ ...formData, full_name: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'الاسم باللغة العربية:' : 'Full Name (Arabic):'}
                        </label>
                        <input
                          type="text"
                          value={formData.full_name_ar}
                          onChange={(e) => setFormData({ ...formData, full_name_ar: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'الاسم بالإنجليزية:' : 'Full Name (English):'}
                        </label>
                        <input
                          type="text"
                          value={formData.full_name_en}
                          onChange={(e) => setFormData({ ...formData, full_name_en: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'الرقم القومي (14 رقم):' : 'National ID (14 digits):'}
                        </label>
                        <input
                          type="text"
                          maxLength={14}
                          value={formData.national_id}
                          onChange={(e) => setFormData({ ...formData, national_id: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white font-mono focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'تاريخ انتهاء الرقم القومي:' : 'National ID Expiry:'}
                        </label>
                        <input
                          type="date"
                          value={formData.id_expiry_date}
                          disabled={!isSuperAdmin}
                          onChange={(e) => setFormData({ ...formData, id_expiry_date: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'رقم الهاتف الشخصي:' : 'Mobile Phone:'}
                        </label>
                        <input
                          type="text"
                          value={formData.mobile}
                          onChange={(e) => setFormData({ ...formData, mobile: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'تاريخ انتهاء الإقامة:' : 'Residence Expiry:'}
                        </label>
                        <input
                          type="date"
                          value={formData.residence_expiry}
                          disabled={!isSuperAdmin}
                          onChange={(e) => setFormData({ ...formData, residence_expiry: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'تاريخ انتهاء جواز السفر:' : 'Passport Expiry:'}
                        </label>
                        <input
                          type="date"
                          value={formData.passport_expiry}
                          disabled={!isSuperAdmin}
                          onChange={(e) => setFormData({ ...formData, passport_expiry: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'تاريخ الميلاد:' : 'Birth Date:'}
                        </label>
                        <input
                          type="date"
                          value={formData.birth_date}
                          onChange={(e) => setFormData({ ...formData, birth_date: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'الموقف من التجنيد:' : 'Military Status:'}
                        </label>
                        <select
                          value={formData.military_status}
                          onChange={(e) => setFormData({ ...formData, military_status: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none cursor-pointer"
                        >
                          {MILITARY_STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {isRtl ? opt.labelAr : opt.labelEn}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'المؤهل الدراسي:' : 'Academic Qualification:'}
                        </label>
                        <input
                          type="text"
                          value={formData.qualification}
                          onChange={(e) => setFormData({ ...formData, qualification: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'رقم هاتف الطوارئ:' : 'Emergency Contact Phone:'}
                        </label>
                        <input
                          type="text"
                          value={formData.emergency_contact_phone}
                          onChange={(e) =>
                            setFormData({ ...formData, emergency_contact_phone: e.target.value })
                          }
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'صلة القرابة للطوارئ:' : 'Emergency Contact Relation:'}
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. Father / Spouse / Brother"
                          value={formData.emergency_contact_relation}
                          onChange={(e) =>
                            setFormData({ ...formData, emergency_contact_relation: e.target.value })
                          }
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                        {isRtl ? 'العنوان بالتفصيل:' : 'Residential Address:'}
                      </label>
                      <input
                        type="text"
                        value={formData.address}
                        onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                      />
                    </div>
                  </div>
                )}

                {/* ─── TAB 2: JOB & WORK SCHEDULE ────────────────────────── */}
                {activeModalTab === 'job' && (
                  <div className="space-y-4 animate-in">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'المسمى الوظيفي:' : 'Job Title:'}
                        </label>
                        <input
                          type="text"
                          value={formData.job_title}
                          onChange={(e) => setFormData({ ...formData, job_title: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'القسم الإداري:' : 'Department:'}
                        </label>
                        <select
                          value={formData.department_id}
                          onChange={(e) => setFormData({ ...formData, department_id: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none cursor-pointer"
                        >
                          <option value="">{isRtl ? 'اختر القسم...' : 'Select Department...'}</option>
                          {departments.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'الدور والصلاحية في النظام:' : 'System Role:'}
                        </label>
                        <select
                          value={formData.role}
                          onChange={(e) =>
                            setFormData({ ...formData, role: e.target.value as UserRole })
                          }
                          disabled={!isSuperAdmin}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none cursor-pointer"
                        >
                          <option value="employee">Employee / موظف</option>
                          <option value="manager">Manager / مدير فريق</option>
                          <option value="super_admin">Super Admin / مشرف عام</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'تاريخ التعيين:' : 'Hire Date:'}
                        </label>
                        <input
                          type="date"
                          value={formData.hire_date}
                          onChange={(e) => setFormData({ ...formData, hire_date: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'نوع التعاقد:' : 'Contract Type:'}
                        </label>
                        <select
                          value={formData.contract_type}
                          onChange={(e) => setFormData({ ...formData, contract_type: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none cursor-pointer"
                        >
                          {CONTRACT_TYPES.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'تاريخ نهاية التعاقد:' : 'Contract End Date:'}
                        </label>
                        <input
                          type="date"
                          value={formData.contract_end_date}
                          disabled={!isSuperAdmin}
                          onChange={(e) =>
                            setFormData({ ...formData, contract_end_date: e.target.value })
                          }
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'نهاية فترة التجربة:' : 'Probation End Date:'}
                        </label>
                        <input
                          type="date"
                          value={formData.probation_end_date}
                          disabled={!isSuperAdmin}
                          onChange={(e) =>
                            setFormData({ ...formData, probation_end_date: e.target.value })
                          }
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'رصيد الإجازات السنوي (أيام):' : 'Annual Leave (Days):'}
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={formData.annual_leave_allowance}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              annual_leave_allowance: e.target.value === '' ? '' : Number(e.target.value),
                            })
                          }
                          placeholder={isRtl ? 'يحدده المسؤول' : 'Set by admin'}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none font-sans"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'رصيد الإجازة العارضة (أيام):' : 'Casual Leave (Days):'}
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={formData.casual_leave_allowance}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              casual_leave_allowance: e.target.value === '' ? '' : Number(e.target.value),
                            })
                          }
                          placeholder={isRtl ? 'يحدده المسؤول' : 'Set by admin'}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none font-sans"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'رصيد الإجازة المرضية (أيام):' : 'Sick Leave (Days):'}
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={formData.sick_leave_allowance}
                          onChange={(e) =>
                            setFormData({
                              ...formData,
                              sick_leave_allowance: e.target.value === '' ? '' : Number(e.target.value),
                            })
                          }
                          placeholder={isRtl ? 'يحدده المسؤول' : 'Set by admin'}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none font-sans"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'الوردية المحددة (Shift):' : 'Assigned Shift:'}
                        </label>
                        <select
                          value={formData.shift_id}
                          onChange={(e) => setFormData({ ...formData, shift_id: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none cursor-pointer"
                        >
                          <option value="">{isRtl ? 'الوردية الافتراضية للشركة' : 'Default Company Shift'}</option>
                          {shifts.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} ({s.start_time} - {s.end_time})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'المدير المباشر:' : 'Direct Supervisor / Manager:'}
                        </label>
                        <select
                          value={formData.manager_id}
                          onChange={(e) => setFormData({ ...formData, manager_id: e.target.value })}
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none cursor-pointer"
                        >
                          <option value="">{isRtl ? 'بدون مدير مباشر' : 'No direct manager'}</option>
                          {users
                            .filter((u) => u.id !== formData.id)
                            .map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.full_name} ({u.job_title || u.role})
                              </option>
                            ))}
                        </select>
                      </div>
                    </div>

                    {/* Remote & Flexible options */}
                    <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 space-y-3">
                      <h4 className="text-xs font-extrabold text-slate-900 dark:text-white">
                        {isRtl ? 'سياسات العمل عن بُعد والدوام المرن' : 'Remote & Flexible Work Overrides'}
                      </h4>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-800 dark:text-slate-200">
                          <input
                            type="checkbox"
                            checked={formData.is_remote}
                            onChange={(e) => setFormData({ ...formData, is_remote: e.target.checked })}
                            className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500"
                          />
                          <span>{isRtl ? 'موظف عن بُعد (تخطي البصمة المكانية)' : 'Remote Employee (Bypass Geofence)'}</span>
                        </label>

                        <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-800 dark:text-slate-200">
                          <input
                            type="checkbox"
                            checked={formData.is_flexible}
                            onChange={(e) =>
                              setFormData({ ...formData, is_flexible: e.target.checked })
                            }
                            className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500"
                          />
                          <span>{isRtl ? 'دوام مرن (حساب الساعات بدون تقيد بوقت الحضور)' : 'Flexible Hours (Evaluate Session Hours)'}</span>
                        </label>
                      </div>

                      {formData.is_flexible && (
                        <div>
                          <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                            {isRtl ? 'ساعات العمل اليومية المطلوبة:' : 'Required Daily Hours:'}
                          </label>
                          <input
                            type="number"
                            min="1"
                            max="24"
                            value={formData.required_daily_hours}
                            onChange={(e) =>
                              setFormData({ ...formData, required_daily_hours: Number(e.target.value) })
                            }
                            className="w-32 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-950 dark:text-white"
                          />
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* ─── TAB 3: FINANCIALS & PAYOUT ───────────────────────── */}
                {activeModalTab === 'financials' && isSuperAdmin && (
                  <div className="space-y-4 animate-in">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'الراتب الأساسي الشهري (ج.م):' : 'Monthly Basic Salary (EGP):'}
                        </label>
                        <input
                          type="number"
                          disabled={!canEditFinancials}
                          value={formData.basic_salary}
                          onChange={(e) =>
                            setFormData({ ...formData, basic_salary: Number(e.target.value) })
                          }
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white font-sans focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'نسبة العمولة الافتراضية (%):' : 'Commission Rate (%):'}
                        </label>
                        <input
                          type="number"
                          disabled={!canEditFinancials}
                          value={formData.commission_rate}
                          onChange={(e) =>
                            setFormData({ ...formData, commission_rate: Number(e.target.value) })
                          }
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white font-sans focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'نسبة ضريبة كسب العمل (%):' : 'Income Tax Rate (%):'}
                        </label>
                        <input
                          type="number"
                          step="0.5"
                          disabled={!canEditFinancials}
                          value={formData.income_tax_rate}
                          onChange={(e) =>
                            setFormData({ ...formData, income_tax_rate: Number(e.target.value) })
                          }
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white font-sans focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'الرقم التأميني:' : 'Social Insurance No:'}
                        </label>
                        <input
                          type="text"
                          disabled={!canEditFinancials}
                          value={formData.insurance_number}
                          onChange={(e) =>
                            setFormData({ ...formData, insurance_number: e.target.value })
                          }
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'خصم التأمين الاجتماعي (ج.م):' : 'Social Insurance (EGP):'}
                        </label>
                        <input
                          type="number"
                          disabled={!canEditFinancials}
                          value={formData.social_insurance}
                          onChange={(e) =>
                            setFormData({ ...formData, social_insurance: Number(e.target.value) })
                          }
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white font-sans focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                          {isRtl ? 'خصم التأمين الصحي (ج.م):' : 'Health Insurance (EGP):'}
                        </label>
                        <input
                          type="number"
                          disabled={!canEditFinancials}
                          value={formData.health_insurance}
                          onChange={(e) =>
                            setFormData({ ...formData, health_insurance: Number(e.target.value) })
                          }
                          className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white font-sans focus:outline-none"
                        />
                      </div>
                    </div>

                    {/* PAYOUT CHANNEL SELECTOR & CONDITIONAL INPUTS */}
                    <div className="p-4 rounded-2xl bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800 space-y-4">
                      <h4 className="text-xs font-extrabold text-emerald-800 dark:text-emerald-300 uppercase tracking-wider flex items-center gap-1.5">
                        <CreditCard className="w-4 h-4" />
                        {isRtl ? 'قناة صرف الراتب والتحويل' : 'Salary Payout Channel Setup'}
                      </h4>

                      <div>
                        <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-2">
                          {isRtl ? 'اختر وسيلة الصرف المعتمدة:' : 'Select Payout Channel:'}
                        </label>
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                          {PAYOUT_METHODS.map((method) => {
                            const isSelected = formData.payout_method === method.value;
                            return (
                              <button
                                key={method.value}
                                type="button"
                                disabled={!canEditFinancials}
                                onClick={() => setFormData({ ...formData, payout_method: method.value })}
                                className={`p-3 rounded-xl border text-xs font-bold flex flex-col items-center gap-1.5 transition-all cursor-pointer ${
                                  isSelected
                                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-emerald-400'
                                }`}
                              >
                                {method.value === 'bank_transfer' && <CreditCard className="w-4 h-4" />}
                                {method.value === 'instapay' && <Send className="w-4 h-4" />}
                                {method.value === 'e_wallet' && <Wallet className="w-4 h-4" />}
                                {method.value === 'fawry' && <Zap className="w-4 h-4" />}
                                {method.value === 'cash' && <DollarSign className="w-4 h-4" />}
                                <span>{isRtl ? method.labelAr : method.labelEn}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Conditional Fields: Bank Transfer */}
                      {formData.payout_method === 'bank_transfer' && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                          <div>
                            <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                              {isRtl ? 'اسم البنك:' : 'Bank Name:'}
                            </label>
                            <input
                              type="text"
                              placeholder="e.g. CIB / NBE / QNB"
                              value={formData.bank_name}
                              onChange={(e) => setFormData({ ...formData, bank_name: e.target.value })}
                              className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                              {isRtl ? 'رقم الحساب البنكي:' : 'Account Number:'}
                            </label>
                            <input
                              type="text"
                              value={formData.bank_account_number}
                              onChange={(e) =>
                                setFormData({ ...formData, bank_account_number: e.target.value })
                              }
                              className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                              {isRtl ? 'رقم الآيبان (IBAN):' : 'IBAN:'}
                            </label>
                            <input
                              type="text"
                              placeholder="EG..."
                              value={formData.iban}
                              onChange={(e) => setFormData({ ...formData, iban: e.target.value })}
                              className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white font-mono"
                            />
                          </div>
                        </div>
                      )}

                      {/* Conditional Fields: InstaPay */}
                      {formData.payout_method === 'instapay' && (
                        <div className="pt-2">
                          <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                            {isRtl ? 'عنوان الدفع اللحظي / إنستاباي (IPA / Handle):' : 'InstaPay Handle / Address:'}
                          </label>
                          <input
                            type="text"
                            placeholder="username@instapay or mobile"
                            value={formData.instapay_handle}
                            onChange={(e) =>
                              setFormData({ ...formData, instapay_handle: e.target.value })
                            }
                            className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white font-mono"
                          />
                        </div>
                      )}

                      {/* Conditional Fields: E-Wallet */}
                      {formData.payout_method === 'e_wallet' && (
                        <div className="pt-2">
                          <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                            {isRtl ? 'رقم المحفظة الإلكترونية (فودافون كاش / أورنج / اتصالات / وي):' : 'E-Wallet Registered Phone:'}
                          </label>
                          <input
                            type="text"
                            placeholder="010XXXXXXXX / 011... / 012... / 015..."
                            value={formData.wallet_phone_number}
                            onChange={(e) =>
                              setFormData({ ...formData, wallet_phone_number: e.target.value })
                            }
                            className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white font-mono"
                          />
                        </div>
                      )}

                      {/* Conditional Fields: Fawry */}
                      {formData.payout_method === 'fawry' && (
                        <div className="pt-2">
                          <label className="block text-xs font-bold text-slate-900 dark:text-slate-200 mb-1">
                            {isRtl ? 'رقم الهاتف المسجل في فوري (Mobile Number):' : 'Fawry Registered Mobile Number:'}
                          </label>
                          <input
                            type="tel"
                            placeholder="010XXXXXXXX / 011... / 012... / 015..."
                            value={formData.fawry_mobile_number}
                            onChange={(e) =>
                              setFormData({ ...formData, fawry_mobile_number: e.target.value })
                            }
                            className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-950 dark:text-white font-mono"
                          />
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* ─── TAB 4: DOCUMENT VAULT ────────────────────────────── */}
                {activeModalTab === 'vault' && (
                  <div className="space-y-4 animate-in">
                    <div className="p-3 bg-slate-100 dark:bg-slate-800/80 rounded-xl text-xs flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-slate-800 dark:text-slate-200">
                        {isRtl ? 'خزينة مسوغات التعيين والمستندات الرسمية' : 'Official HR Document Vault'}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        Supabase Storage: <code className="font-mono text-emerald-600">employee-documents</code>
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* 1. National ID Front */}
                      <DocumentUploader
                        tenantId={currentUser?.tenant_id}
                        userId={formData.id}
                        documentType="national_id_front"
                        labelEn="National ID (Front)"
                        labelAr="بطاقة الرقم القومي (الوجه الأمامي)"
                        currentUrl={formData.national_id_front_url}
                        onUrlChange={(url) => setFormData({ ...formData, national_id_front_url: url })}
                      />

                      {/* 2. National ID Back */}
                      <DocumentUploader
                        tenantId={currentUser?.tenant_id}
                        userId={formData.id}
                        documentType="national_id_back"
                        labelEn="National ID (Back)"
                        labelAr="بطاقة الرقم القومي (الوجه الخلفي)"
                        currentUrl={formData.national_id_back_url}
                        onUrlChange={(url) => setFormData({ ...formData, national_id_back_url: url })}
                      />

                      {/* 3. Criminal Record */}
                      <DocumentUploader
                        tenantId={currentUser?.tenant_id}
                        userId={formData.id}
                        documentType="criminal_record"
                        labelEn="Criminal Record (فيش وتشبيه)"
                        labelAr="صحيفة الحالة الجنائية (فيش وتشبيه ساري)"
                        currentUrl={formData.criminal_record_url}
                        onUrlChange={(url) => setFormData({ ...formData, criminal_record_url: url })}
                      />

                      {/* 4. Graduation Certificate */}
                      <DocumentUploader
                        tenantId={currentUser?.tenant_id}
                        userId={formData.id}
                        documentType="graduation_cert"
                        labelEn="Graduation Certificate (شهادة المؤهل)"
                        labelAr="شهادة المؤهل الدراسي / التخرج"
                        currentUrl={formData.graduation_cert_url}
                        onUrlChange={(url) => setFormData({ ...formData, graduation_cert_url: url })}
                      />

                      {/* 5. Military Certificate */}
                      <DocumentUploader
                        tenantId={currentUser?.tenant_id}
                        userId={formData.id}
                        documentType="military_cert"
                        labelEn="Military Service Certificate (شهادة التجنيد)"
                        labelAr="شهادة تأدية الخدمة العسكرية / الإعفاء"
                        currentUrl={formData.military_cert_url}
                        onUrlChange={(url) => setFormData({ ...formData, military_cert_url: url })}
                      />

                      {/* 6. Insurance Printout */}
                      <DocumentUploader
                        tenantId={currentUser?.tenant_id}
                        userId={formData.id}
                        documentType="insurance_print"
                        labelEn="Social Insurance Printout (برنت تأميني)"
                        labelAr="برنت الرقم التأميني المعتمد (س1)"
                        currentUrl={formData.insurance_print_url}
                        onUrlChange={(url) => setFormData({ ...formData, insurance_print_url: url })}
                      />
                    </div>
                  </div>
                )}

                {/* Modal Footer Buttons */}
                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(false)}
                    className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
                  >
                    {isRtl ? 'إلغاء' : 'Cancel'}
                  </button>

                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={saving || !formData.full_name}
                      className="gradient-btn px-6 py-2 rounded-xl text-xs font-bold text-white shadow-xs cursor-pointer flex items-center gap-1.5"
                    >
                      {saving && <RefreshCw className="w-4 h-4 animate-spin" />}
                      <span>
                        {modalMode === 'create'
                          ? isRtl
                            ? 'حفظ وإنشاء الموظف'
                            : 'Create Profile'
                          : isRtl
                          ? 'حفظ التعديلات'
                          : 'Save Changes'}
                      </span>
                    </button>
                  </div>
                </div>
              </form>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
