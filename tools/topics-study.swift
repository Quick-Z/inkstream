// 在 macOS 本机重放四个候选的排序对比，不读浏览器数据或调用在线模型。
// 从仓库根目录运行 swift tools/topics-study.swift 。仅用于研究，不随扩展运行。
import Foundation
import NaturalLanguage

struct Trial: Decodable {
    struct Idea: Decodable {
        let title: String
        let angle: String
    }
    struct Reply: Decodable { let ideas: [Idea] }
    struct Arm: Decodable {
        let arm: String
        let reply: Reply
    }
    let published: [String]
    let arms: [Arm]
}
let file = URL(fileURLWithPath: "test/fixtures/topics-replay.json")
let sample = try JSONDecoder().decode(Trial.self, from: Data(contentsOf: file))
guard let model = NLEmbedding.sentenceEmbedding(for: .simplifiedChinese) else {
    print("本机没有可用的简体中文句向量。")
    exit(1)
}
func similarity(_ a: String, _ b: String) -> Double {
    1 - model.distance(between: a, and: b, distanceType: .cosine)
}
func bigrams(_ text: String) -> Set<String> {
    let chars = Array(text.lowercased().replacingOccurrences(of: "sqlite", with: "").filter { $0.isLetter })
    return Set(zip(chars, chars.dropFirst()).map { String([$0, $1]) })
}
let arms = sample.arms
let ids = Array(arms.indices)
func id(_ index: Int) -> String { arms[index].arm }
func idea(_ index: Int) -> Trial.Idea { arms[index].reply.ideas[0] }

print("两两比较 · 去领域词后标题二元组 Jaccard / 标题余弦 / 标题与角度余弦")
for i in ids {
    for j in ids where j > i {
        let x = idea(i), y = idea(j)
        let a = bigrams(x.title), b = bigrams(y.title)
        let lexical = Double(a.intersection(b).count) / Double(max(1, a.union(b).count))
        print(id(i) + id(j), lexical, similarity(x.title, y.title),
              similarity(x.title + x.angle, y.title + y.angle))
    }
}

// 以固定探针做探索性对比。手写画像是压缩样本，不代表对真实作者的判断。
let direction = "SQLite 断电恢复"
let profile = "独立开发者，关注 SQLite 本地应用和离线同步"
func relevance(_ i: Int) -> Double { similarity(idea(i).title, direction) }
print("候选 · 探针 / 原标题集合 / 手写画像")
for i in ids {
    print(id(i), relevance(i), similarity(idea(i).title, sample.published.joined(separator: " ")),
          similarity(idea(i).title, profile))
}
let ranked = ids.sorted { relevance($0) > relevance($1) }
let first = ranked[0]
func score(_ i: Int) -> Double {
    0.5 * relevance(i) - 0.5 * similarity(idea(i).title, idea(first).title)
}
let second = ranked.dropFirst().max { score($0) < score($1) }!
print("仅相关性", ranked.prefix(2).map(id), "MMR", [first, second].map(id))
