import Foundation

@main
struct CoreTests {
    static func main() throws {
        setvbuf(stdout, nil, _IOLBF, 0)
        let ids: [Key] = try API.decode(Data(#"[1,"2","9007199254740993"]"#.utf8))
        precondition(ids.map(\.description) == ["1","2","9007199254740993"])
        let zero: Key? = try? API.decode(Data("0".utf8))
        precondition(zero == nil)
        let photo = "https://bucket.cos.ap-guangzhou.myqcloud.com/outfit/photo.jpg"
        let signed = URL(string: photo + "?q-ak=abc&q-sign-time=1;2&q-signature=old")!
        precondition(API.photoKey(signed) == URL(string: photo))
        precondition(API.photoKey(URL(string: photo + "?q-signature=new")!) == API.photoKey(signed))
        precondition(API.photoKey(URL(string: photo + "?size=small&q-signature=new")!) != API.photoKey(signed))
        precondition(API.photoKey(URL(string: photo + ".new?q-signature=old")!) != API.photoKey(signed))
        let other = URL(string: "https://example.org/test?q-signature=1")!
        precondition(API.photoKey(other) == other)
        let cached = ListPageState(version: 2, query: [:], hasMore: true)
        precondition(cached.isFresh(version: 2, query: [:], now: cached.loadedAt.addingTimeInterval(299)))
        precondition(!cached.isFresh(version: 2, query: [:], now: cached.loadedAt.addingTimeInterval(300)))
        precondition(!cached.isFresh(version: 3, query: [:]))
        precondition(!cached.isFresh(version: 2, query: ["color":"蓝色"]))
        let history = Data("""
        {"records":[{"id":"42","created_at":"2026-12-20T21:35:00.000Z","score":88,
          "top":{"name":"白色","hex":"#FFFFFF","hsl":""},"bottom":{"name":"黑色","hex":"#000000","hsl":""},
          "comment":"","grade":"","sub":"","top_bad":false,"bottom_bad":false,
          "top_like":false,"bottom_like":true,"garments":[],"photo_url":"https://fixture.invalid/photo"}],
          "has_more":false}
        """.utf8)
        let page: RecordPage = try API.decode(history)
        precondition(!page.hasMore && page.records.first?.id.value == 42 && page.records.first?.bottomLike == true)
        let invalidSummary: Summary? = try? API.decode(history)
        precondition(invalidSummary == nil)
        let summary: Summary = try API.decode(Data(#"{"records":[],"today_count":0}"#.utf8))
        precondition(summary.todayCount == 0 && summary.records.isEmpty)
        let choices: Portrait = try API.decode(Data("""
        {"photo_url":null,"records":[{"id":"42","created_at":"2026-12-20T21:35:00Z",
         "photo_url":"https://fixture.invalid/outfit/a.jpg?signature=temporary"}],"has_more":true}
        """.utf8))
        precondition(choices.hasMore && choices.suggested?.tryonFields == [
            "person_record_id":"42", "person_photo_path":"/outfit/a.jpg"
        ])
        let saved = Portrait(photoUrl: URL(string: "https://fixture.invalid/default"), records: choices.records, hasMore: false)
        precondition(saved.suggested == nil)
        precondition(Portrait(photoUrl: nil, records: [], hasMore: false).suggested == nil)
        let date = Beijing.parse("2026-12-31T16:01:00.000Z")!
        let filter = HistoryFilter(period: "按日", date: date, color: "牛仔蓝", garment: ids[1], byScore: true)
        precondition(filter.query == ["day":"2027-01-01", "color":"牛仔蓝", "garment_id":"2", "sort":"score"])
        precondition(Beijing.key(date, month: true) == "2027-01")
        precondition(RGB(5,5,7).name == "黑色")
        precondition(RGB(255,255,255).swatch.harmony(RGB(0,0,0).swatch).title == "反差")
        var bytes = [UInt8]()
        for y in 0..<100 {
            for x in 0..<100 {
                let edge = x < 6 || x >= 94 || y < 6 || y >= 94
                let color: [UInt8] = edge ? [255,255,255] : y < 52 ? [225,10,20] : [50,90,190]
                bytes += color + [255]
            }
        }
        let pixels = Pixels(rgba: bytes, width: 100, height: 100)
        let (upper, lower) = pixels.analyze(0.52)
        precondition(upper.hex == "#E10A14" && lower.hex == "#325ABE")
        precondition(pixels.pick(x: 0.5, y: 0.4).hex == upper.hex)
        precondition(pixels.pick(x: 1, y: 1).hex == "#FFFFFF")
        print("Core regression passed")
    }
}
