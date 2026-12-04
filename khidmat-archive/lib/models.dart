import 'package:path/path.dart' as p;

const kCategories = <String>[
  'Bayaan',
  'Sabaq',
  'Ilmi Mawaad',
  'Waaz',
  'Awraaq',
  'Kutub',
  'Manzoori',
  'Reports',
  'Other',
];

const kStatuses = <String>['Draft', 'Under review', 'Manzoor'];

const kLanguages = <String>[
  'Lisan al-Dawat',
  'Arabic',
  'English',
  'Gujarati',
  'Urdu',
  'Other',
];

class Doc {
  Doc({
    this.id,
    required this.title,
    required this.category,
    this.status = 'Draft',
    this.language = '',
    this.hijriDate = '',
    this.mauze = '',
    this.tags = '',
    this.notes = '',
    this.filePath = '',
    this.originalName = '',
    this.sizeBytes = 0,
    DateTime? addedAt,
    DateTime? updatedAt,
  })  : addedAt = addedAt ?? DateTime.now(),
        updatedAt = updatedAt ?? DateTime.now();

  int? id;
  String title;
  String category;
  String status;
  String language;
  String hijriDate;
  String mauze;
  String tags;
  String notes;

  /// Path of the stored file, relative to the library folder.
  String filePath;
  String originalName;
  int sizeBytes;
  DateTime addedAt;
  DateTime updatedAt;

  String get extension => p.extension(originalName).toLowerCase();

  factory Doc.fromRow(Map<String, dynamic> r) => Doc(
        id: r['id'] as int,
        title: r['title'] as String,
        category: r['category'] as String,
        status: r['status'] as String,
        language: (r['language'] ?? '') as String,
        hijriDate: (r['hijri_date'] ?? '') as String,
        mauze: (r['mauze'] ?? '') as String,
        tags: (r['tags'] ?? '') as String,
        notes: (r['notes'] ?? '') as String,
        filePath: r['file_path'] as String,
        originalName: r['original_name'] as String,
        sizeBytes: (r['size_bytes'] ?? 0) as int,
        addedAt: DateTime.parse(r['added_at'] as String),
        updatedAt: DateTime.parse(r['updated_at'] as String),
      );

  /// What the phone page receives. Notes stay on the computer.
  Map<String, Object?> toJson() => {
        'id': id,
        'title': title,
        'category': category,
        'status': status,
        'language': language,
        'hijriDate': hijriDate,
        'mauze': mauze,
        'tags': tags,
        'name': originalName,
        'size': sizeBytes,
      };
}
