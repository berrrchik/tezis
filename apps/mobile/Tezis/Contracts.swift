// Сгенерировано из packages/contracts/contract.json. Не править руками.
import Foundation

public struct BriefRequest: Codable {
    public let text: String
}

public struct BriefResponse: Codable {
    public let id: String
    public let title: String
    public let summary: String
    public let bullets: [String]
    public let actions: [String]
    public let model: String
    public let cached: Bool
}

public struct ErrorResponse: Codable {
    public let error: String
}
