import 'package:flutter/material.dart';

final _rtl = RegExp(r'[֐-ࣿיִ-﷿ﹰ-﻿]');
final _ltr = RegExp(r'[A-Za-zÀ-ɏऀ-૿]');

/// Direction from the first "strong" letter, so LSD/Arabic titles read right-to-left.
TextDirection dirOf(String s) {
  for (final r in s.runes) {
    final ch = String.fromCharCode(r);
    if (_rtl.hasMatch(ch)) return TextDirection.rtl;
    if (_ltr.hasMatch(ch)) return TextDirection.ltr;
  }
  return TextDirection.ltr;
}

IconData iconFor(String ext) => switch (ext) {
      '.pdf' => Icons.picture_as_pdf_outlined,
      '.doc' || '.docx' || '.odt' || '.rtf' || '.txt' => Icons.article_outlined,
      '.jpg' || '.jpeg' || '.png' || '.webp' || '.tif' || '.tiff' => Icons.image_outlined,
      '.mp3' || '.m4a' || '.wav' || '.aac' => Icons.audiotrack_outlined,
      '.mp4' || '.mov' || '.mkv' => Icons.movie_outlined,
      '.xls' || '.xlsx' || '.csv' => Icons.table_chart_outlined,
      '.ppt' || '.pptx' => Icons.slideshow_outlined,
      _ => Icons.insert_drive_file_outlined,
    };

Color statusColor(String s) => switch (s) {
      'Manzoor' => const Color(0xFF2E7D32),
      'Under review' => const Color(0xFFB26A00),
      _ => const Color(0xFF616161),
    };

IconData statusIcon(String s) => switch (s) {
      'Manzoor' => Icons.verified_outlined,
      'Under review' => Icons.rate_review_outlined,
      _ => Icons.edit_note_outlined,
    };
