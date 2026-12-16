import type { Config, Identity, Lot, Supplier, Task } from './domain';
export const ids = {
  coop: '10000000-0000-4000-8000-000000000001',
  producer: '20000000-0000-4000-8000-000000000001',
  supervisor: '20000000-0000-4000-8000-000000000002',
  device: '30000000-0000-4000-8000-000000000001',
  config: '40000000-0000-4000-8000-000000000001',
  supplier: '50000000-0000-4000-8000-000000000001',
  whey: '60000000-0000-4000-8000-000000000001',
  batch: '60000000-0000-4000-8000-000000000002',
  packaging: '60000000-0000-4000-8000-000000000003',
  material: '60000000-0000-4000-8000-000000000004',
};
export const demoIdentity: Identity = {
  id: ids.producer,
  cooperative_id: ids.coop,
  username: 'rima',
  display_name: 'Rima Haddad',
  roles: ['producer'],
  authorizations: { receive_whey: true },
};
export const demoConfig: Config = {
  id: ids.config,
  placeholder: true,
  definition: {
    session_inactivity_minutes: 30,
    session_offline_days: 7,
    reception_measurements: [
      { key: 'ph', min: 4, max: 6, min_plausible: 0, max_plausible: 14, required: true },
      { key: 'reception_temperature', min: 0, max: 5, min_plausible: -10, max_plausible: 60, required: true },
    ],
    packaging_options: ['kraft', 'transparent', 'vacuum', 'container'],
    shelf_life_by_package: { kraft: 180, transparent: 180, vacuum: 180, container: 180 },
    label_template: {
      product: { en: 'Whey kishk', ar: 'كشك بمصل الحليب' },
      ingredients: { en: ['Whey', 'Bulgur', 'Salt'], ar: ['مصل الحليب', 'برغل', 'ملح'] },
      allergens: { en: ['Milk', 'Gluten'], ar: ['الحليب', 'الغلوتين'] },
      storage_advice: { en: 'Keep cool and dry', ar: 'يحفظ بمكان بارد وجاف' },
    },
    expected_yield: { min: 0.1, max: 2 },
    multi_lot: true,
    blending_enabled: false,
    self_release: false,
    lab_before_release: false,
    // The project lead's rules (Dec 2026): only critical checks block, whey first, automatic acceptance and
    // release, workers close fixed problems, and jars out of stock. The server applies them from these switches.
    blocking_checks: 'critical',
    require_whey: true,
    auto_accept_whey: true,
    worker_problem_fix: true,
    auto_release: true,
    jars_out: true,
    whey_max_age_hours: 48,
    shelf_life_days: 180,
    // Four pages for the worker (project lead, Dec 2026): Mix, Ferment, Dry, Pack.
    phases: [
      { key: 'mix', label: { en: 'Mix', ar: 'الخلط' } },
      { key: 'ferment', label: { en: 'Ferment', ar: 'التخمير' } },
      { key: 'dry', label: { en: 'Dry', ar: 'التجفيف' } },
      { key: 'pack', label: { en: 'Pack', ar: 'التعبئة' } },
    ],
    // Sample ratios only, awaiting the project's recipe: about 1 kg bulgur to 3 kg of the dairy base, salt about 2 %.
    recipe: {
      ingredients: [
        { name: { en: 'Bulgur', ar: 'برغل' }, per_kg_whey: 0.33 },
        { name: { en: 'Salt', ar: 'ملح' }, per_kg_whey: 0.02 },
      ],
    },
    stages: [
      // Sample wording only: the cooperative's approved procedure replaces these instructions.
      {
        key: 'preparation',
        phase: 'mix',
        label: { en: 'Preparation', ar: 'التحضير' },
        expected_hours: 4,
        instructions: {
          en: 'Clean and prepare the area and equipment, weigh the ingredients, then complete the hygiene check.',
          ar: 'نظّف وجهّز المكان والمعدات، وزِن المكونات، ثم أكمل فحص النظافة.',
        },
      },
      {
        key: 'mixing',
        phase: 'mix',
        label: { en: 'Mixing', ar: 'الخلط' },
        expected_hours: 4,
        instructions: {
          en: 'Mix the whey with the bulgur and salt until even, then cover the container.',
          ar: 'اخلط المصل مع البرغل والملح حتى يتجانس الخليط، ثم غطِّ الوعاء.',
        },
      },
      {
        key: 'fermentation',
        phase: 'ferment',
        label: { en: 'Fermentation', ar: 'التخمير' },
        // Lebanese practice: about 6-9 days with daily kneading (see docs/WORKER_REVAMP.md, sources).
        expected_hours: 168,
        instructions: {
          en: 'Keep the mix covered in a clean container. Knead it once a day and record it, with the pH and temperature when you measure them.',
          ar: 'أبقِ الخليط مغطى في وعاء نظيف. اعجنه مرة في اليوم وسجّل ذلك، مع درجة الحموضة والحرارة عندما تقيسهما.',
        },
      },
      {
        key: 'drying',
        phase: 'dry',
        label: { en: 'Drying', ar: 'التجفيف' },
        expected_hours: 120,
        instructions: {
          en: 'Spread the kishk in thin layers to dry, protected from dust and insects, and record the drying check.',
          ar: 'افرد الكشك بطبقات رقيقة ليجف، محمياً من الغبار والحشرات، وسجّل فحص التجفيف.',
        },
      },
      {
        key: 'grinding',
        phase: 'pack',
        label: { en: 'Grinding & sieving', ar: 'الطحن والنخل' },
        expected_hours: 8,
        instructions: {
          en: 'When the kishk is fully dry, grind it and sieve it into clean containers.',
          ar: 'عندما يجف الكشك تماماً، اطحنه وانخله في أوعية نظيفة.',
        },
      },
      {
        key: 'packing',
        phase: 'pack',
        label: { en: 'Ready to pack', ar: 'جاهز للتعبئة' },
        instructions: {
          en: 'The kishk is ready. Pack it into clean, dry pouches and record the packing.',
          ar: 'الكشك جاهز. عبّئه في أكياس نظيفة وجافة وسجّل التعبئة.',
        },
      },
    ],
    checkpoints: [
      {
        key: 'hygiene',
        help_module_key: 'gmp',
        help_step: 0,
        stage: 'preparation',
        response_type: 'boolean',
        severity: 'critical',
        checklist_items: [
          { key: 'equipment', label: { en: 'Equipment cleaned and sanitized', ar: 'تنظيف وتعقيم المعدات' } },
          { key: 'area', label: { en: 'Production area clean', ar: 'منطقة الإنتاج نظيفة' } },
          { key: 'personal', label: { en: 'Personal hygiene checked', ar: 'التحقق من النظافة الشخصية' } },
          { key: 'ingredients', label: { en: 'Ingredients inspected', ar: 'فحص المكونات' } },
          { key: 'containers', label: { en: 'Containers protected', ar: 'حماية الحاويات' } },
          { key: 'protection', label: { en: 'Equipment protected from contamination', ar: 'حماية المعدات من التلوث' } },
        ],
        label: { en: 'Pre-production hygiene', ar: 'النظافة قبل الإنتاج' },
        required: true,
      },
      {
        // How the whey was made ready before mixing (Dec 2026 checklist). Recorded once; never blocks.
        key: 'whey_preparation',
        stage: 'mixing',
        label: { en: 'Whey preparation', ar: 'تحضير المصل' },
        response_type: 'choice',
        options: [
          { key: 'filtered', label: { en: 'Filtered through a cloth or sieve', ar: 'مُصفّى بقماشة أو مصفاة' } },
          { key: 'settled', label: { en: 'Left to settle, clear whey used', ar: 'تُرك ليرسب واستُعمل المصل الصافي' } },
          { key: 'as_is', label: { en: 'Used as it arrived', ar: 'استُعمل كما وصل' } },
        ],
        required: false,
        severity: 'minor',
      },
      {
        // Optional and repeating: it guides the daily work and leaves a record, but never blocks the next step.
        key: 'kneading',
        stage: 'fermentation',
        label: { en: 'Daily kneading', ar: 'العجن اليومي' },
        response_type: 'boolean',
        required: false,
        interval_hours: 24,
        severity: 'minor',
      },
      {
        // Readings taken whenever someone measures them. No limits until the procedure gives them (Dec 2026).
        key: 'fermentation_ph',
        stage: 'fermentation',
        label: { en: 'Fermentation pH', ar: 'حموضة التخمير (pH)' },
        unit: 'pH',
        min_plausible: 0,
        max_plausible: 14,
        log: true,
        required: false,
        severity: 'minor',
      },
      {
        key: 'fermentation_temperature',
        stage: 'fermentation',
        label: { en: 'Fermentation temperature', ar: 'حرارة التخمير' },
        unit: '°C',
        min_plausible: -10,
        max_plausible: 60,
        log: true,
        required: false,
        severity: 'minor',
      },
      {
        key: 'drying_method',
        stage: 'drying',
        label: { en: 'Drying method', ar: 'طريقة التجفيف' },
        response_type: 'choice',
        options: [
          { key: 'sun', label: { en: 'In the sun', ar: 'تحت الشمس' } },
          { key: 'shade', label: { en: 'In the shade, with air flow', ar: 'في الظل مع تهوية' } },
          { key: 'dryer', label: { en: 'In a dryer or oven', ar: 'في مجفف أو فرن' } },
        ],
        required: false,
        severity: 'minor',
      },
      {
        key: 'drying_temperature',
        help_module_key: 'gmp',
        help_step: 1,
        stage: 'drying',
        label: { en: 'Drying inspection', ar: 'فحص التجفيف' },
        required: true,
        unit: '°C',
        min: 10,
        max: 50,
        min_plausible: -20,
        max_plausible: 150,
        interval_hours: 12,
        severity: 'major',
      },
      {
        // Before grinding: how dry the kishk ended up. A moisture meter reading, or water activity if measured.
        key: 'final_moisture',
        stage: 'grinding',
        label: { en: 'Final moisture', ar: 'الرطوبة النهائية' },
        unit: '%',
        min_plausible: 0,
        max_plausible: 100,
        required: false,
        severity: 'minor',
      },
    ],
  },
};
const base = {
  cooperative_id: ids.coop,
  producer_id: ids.producer,
  device_id: ids.device,
  config_version_id: ids.config,
  observed_at: new Date().toISOString(),
  facts: {},
  sync_status: 'synced' as const,
};
export const demoLots: Lot[] = [
  {
    ...base,
    id: ids.whey,
    type: 'whey',
    code: 'WL-AKR01-261006-01',
    state: 'accepted',
    unit: 'kg',
    initial_quantity: 120,
    available: 35,
    expires_at: new Date(Date.now() + 24 * 3600000).toISOString(),
    supplier_id: ids.supplier,
  },
  {
    ...base,
    id: ids.batch,
    type: 'batch',
    code: 'KB-AKR01-261004-02',
    state: 'in_production',
    unit: 'kg',
    initial_quantity: 0,
    available: 0,
    stage: 'drying',
  },
  {
    ...base,
    id: ids.packaging,
    type: 'packaging',
    code: 'PL-AKR01-260929-01',
    state: 'released',
    unit: 'unit',
    initial_quantity: 96,
    available: 64,
    expires_at: '2027-03-29T00:00:00Z',
    facts: { size_kg: 0.5, package_type: 'kraft' },
  },
  {
    ...base,
    id: ids.material,
    type: 'packaging_material',
    code: 'PM-AKR01-260901-01',
    state: 'received',
    unit: 'unit',
    initial_quantity: 500,
    available: 404,
  },
];
export const demoTasks: Task[] = [
  {
    id: 'task-1',
    kind: 'checkpoint_due',
    lot_id: ids.batch,
    due_at: new Date(Date.now() - 2 * 3600000).toISOString(),
    status: 'open',
    details: { definition_key: 'drying_temperature' },
  },
  {
    id: 'task-2',
    kind: 'expiry',
    lot_id: ids.whey,
    due_at: new Date(Date.now() + 20 * 3600000).toISOString(),
    status: 'open',
    details: {},
  },
  {
    id: 'task-3',
    kind: 'calibration',
    due_at: new Date(Date.now() + 86400000).toISOString(),
    status: 'open',
    details: { label: 'pH meter · PH-02' },
  },
];
export const demoSuppliers: Supplier[] = [
  {
    id: ids.supplier,
    cooperative_id: ids.coop,
    name: 'Cedar Dairy',
    type: 'dairy',
    status: 'approved',
    declarations: { pasteurized: true, starter_culture: 'Cultured labneh', salt_stage: 'After separation' },
  },
];
export const demoEdges = [
  { input_lot_id: ids.whey, output_lot_id: ids.batch },
  { input_lot_id: ids.batch, output_lot_id: ids.packaging },
];
