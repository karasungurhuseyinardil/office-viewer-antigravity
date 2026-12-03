/* Örnek SQL dosyası: "Dış uygulamada aç" testi için.
   Sadece okuma sorguları; hiçbir veritabanını değiştirmez. */
SET NOCOUNT ON;

-- 1) Basit sorgu
SELECT 1 AS Id, N'Kısa Özet' AS Baslik, GETDATE() AS Tarih;

-- 2) CTE ile hiyerarşi örneği
;WITH tree AS (
    SELECT 1 AS Id, CAST(NULL AS INT) AS ParentId, N'Kök' AS Name, 0 AS lvl
    UNION ALL
    SELECT t.Id + 1, t.Id, CONCAT(N'Alt ', t.Id + 1), t.lvl + 1
    FROM tree t
    WHERE t.lvl < 3
)
SELECT * FROM tree ORDER BY lvl, Id;
