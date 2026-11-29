  test('downloaded file names cannot escape the BARQ destination folder', () {
    expect(barqSafeDownloadedFileName('../../photo.jpg'), 'photo.jpg');
    expect(barqSafeDownloadedFileName(r'C:\private\clip.mp4'), 'clip.mp4');
    expect(barqSafeDownloadedFileName(''), 'barq_download');
  });

  test('downloaded file names preserve Arabic letters and replace control characters', () {
    expect(barqSafeDownloadedFileName('تقرير برق 2026.pdf'), 'تقرير برق 2026.pdf');
    expect(barqSafeDownloadedFileName('report\nfinal.pdf'), 'report_final.pdf');
  });