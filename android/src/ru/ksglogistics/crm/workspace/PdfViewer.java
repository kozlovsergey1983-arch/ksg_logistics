package ru.ksglogistics.crm.workspace;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.pdf.PdfRenderer;
import android.os.ParcelFileDescriptor;
import android.view.Gravity;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

final class PdfViewer {
    private static final int MAX_BYTES = 4 * 1024 * 1024;
    private static final int MAX_IMAGE_EDGE = 2200;

    private final Activity activity;
    private final AlertDialog dialog;
    private final ImageView image;
    private final ScrollView scroll;
    private final TextView status;
    private final Button previous;
    private final Button next;
    private PdfRenderer renderer;
    private int pageIndex;

    PdfViewer(Activity activity, String title) {
        this.activity = activity;
        LinearLayout layout = new LinearLayout(activity);
        layout.setOrientation(LinearLayout.VERTICAL);
        status = new TextView(activity);
        status.setGravity(Gravity.CENTER);
        status.setText("Загрузка PDF…");
        layout.addView(status);

        scroll = new ScrollView(activity);
        image = new ImageView(activity);
        image.setAdjustViewBounds(true);
        scroll.addView(image);
        layout.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));

        LinearLayout controls = new LinearLayout(activity);
        controls.setGravity(Gravity.CENTER);
        previous = new Button(activity);
        previous.setText("Назад");
        previous.setEnabled(false);
        previous.setOnClickListener(view -> render(pageIndex - 1));
        controls.addView(previous);
        next = new Button(activity);
        next.setText("Далее");
        next.setEnabled(false);
        next.setOnClickListener(view -> render(pageIndex + 1));
        controls.addView(next);
        layout.addView(controls);

        dialog = new AlertDialog.Builder(activity).setTitle(title).setView(layout)
                .setPositiveButton("Закрыть", null).create();
        dialog.setOnDismissListener(ignored -> {
            image.setImageDrawable(null);
            if (renderer != null) {
                renderer.close();
                renderer = null;
            }
        });
    }

    void open(String url, String cookies) {
        dialog.show();
        dialog.getWindow().setLayout(-1, -1);
        new Thread(() -> {
            try {
                PdfRenderer loaded = load(url, cookies);
                activity.runOnUiThread(() -> {
                    if (!dialog.isShowing() || activity.isDestroyed() || activity.isFinishing()) {
                        loaded.close();
                        return;
                    }
                    renderer = loaded;
                    render(0);
                });
            } catch (IOException | RuntimeException error) {
                activity.runOnUiThread(() -> {
                    if (dialog.isShowing()) status.setText("Не удалось открыть PDF. Попробуйте скачать документ.");
                });
            }
        }, "crm-pdf-download").start();
    }

    private PdfRenderer load(String url, String cookies) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(15000);
        connection.setReadTimeout(15000);
        connection.setRequestProperty("Accept", "application/pdf");
        if (cookies != null) connection.setRequestProperty("Cookie", cookies);

        File temporary = null;
        try {
            String type = connection.getContentType();
            if (connection.getResponseCode() != 200 || type == null ||
                    !"application/pdf".equalsIgnoreCase(type.split(";", 2)[0].trim())) {
                throw new IOException("The CRM did not return a PDF");
            }
            temporary = File.createTempFile("crm-document-", ".pdf", activity.getCacheDir());
            try (InputStream input = connection.getInputStream();
                 FileOutputStream output = new FileOutputStream(temporary)) {
                byte[] buffer = new byte[8192];
                int total = 0;
                for (int count; (count = input.read(buffer)) != -1;) {
                    total += count;
                    if (total > MAX_BYTES) throw new IOException("PDF exceeds the CRM document limit");
                    output.write(buffer, 0, count);
                }
            }

            ParcelFileDescriptor file = ParcelFileDescriptor.open(temporary, ParcelFileDescriptor.MODE_READ_ONLY);
            try {
                return new PdfRenderer(file);
            } catch (IOException | RuntimeException error) {
                file.close();
                throw error;
            }
        } finally {
            connection.disconnect();
            if (temporary != null) temporary.delete();
        }
    }

    private void render(int index) {
        int count = renderer.getPageCount();
        if (index < 0 || index >= count) {
            if (count == 0) status.setText("В PDF нет страниц.");
            return;
        }
        try (PdfRenderer.Page page = renderer.openPage(index)) {
            double scale = (double) MAX_IMAGE_EDGE / Math.max(page.getWidth(), page.getHeight());
            Bitmap bitmap = Bitmap.createBitmap(Math.max(1, (int) (page.getWidth() * scale)),
                    Math.max(1, (int) (page.getHeight() * scale)), Bitmap.Config.ARGB_8888);
            bitmap.eraseColor(Color.WHITE);
            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
            image.setImageBitmap(bitmap);
            scroll.scrollTo(0, 0);
            pageIndex = index;
            status.setText("Страница " + (index + 1) + " из " + count);
            previous.setEnabled(index > 0);
            next.setEnabled(index + 1 < count);
        } catch (RuntimeException error) {
            status.setText("Не удалось показать страницу " + (index + 1) + ".");
        }
    }
}
