import Foundation

@main
struct CoreTests {
    static func main() throws {
        setvbuf(stdout, nil, _IOLBF, 0)
        let ids: [Key] = try API.decode(Data(#"[1,"2","9007199254740993"]"#.utf8))
        precondition(ids.map(\.description) == ["1","2","9007199254740993"])
        let zero: Key? = try? API.decode(Data("0".utf8))
        precondition(zero == nil)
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
