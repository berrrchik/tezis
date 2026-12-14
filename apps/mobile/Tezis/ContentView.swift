import SwiftUI

struct ContentView: View {
    @State private var text = ""
    @State private var result: BriefResponse?
    @State private var errorMessage: String?
    @State private var isLoading = false
    @State private var server = "проверка…"
    @State private var elapsed: Double?

    private let client = APIClient()
    private let sample = """
    Локальная модель работает на устройстве пользователя и не отправляет данные \
    внешнему провайдеру. Память считается как число параметров, умноженное на размер \
    числа: FP16 — два байта, INT8 — один байт, INT4 — примерно половина байта. \
    Квантование уменьшает память, но может терять точность. Контекст тоже занимает \
    память: чем длиннее промпт, тем больше нужно места под KV-кэш и тем медленнее \
    обработка. Для проверки гипотез нужен одинаковый набор вопросов, одинаковая \
    температура и несколько повторов. Нельзя сравнивать модели по одному удачному ответу.
    """

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    header
                    editor
                    actions
                    if let errorMessage {
                        Text(errorMessage)
                            .font(.callout)
                            .foregroundStyle(.red)
                    }
                    if let result {
                        resultView(result)
                    }
                }
                .padding(20)
            }
            .navigationTitle("Тезис")
            .navigationBarTitleDisplayMode(.inline)
            .task {
                server = await client.health()
                if ProcessInfo.processInfo.arguments.contains("--demo") {
                    text = sample
                    await submit()
                }
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("AI-конспект")
                .font(.caption.weight(.semibold))
                .textCase(.uppercase)
                .foregroundStyle(.secondary)
            Text("Вставьте текст — получите резюме, три тезиса и три действия.")
                .font(.title3)
            Text("Сервер: \(server)")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Текст").font(.headline)
                Spacer()
                Text("\(text.trimmingCharacters(in: .whitespacesAndNewlines).count) / 6000")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            ZStack(alignment: .topLeading) {
                if text.isEmpty {
                    Text("От 200 до 6000 символов")
                        .foregroundStyle(.tertiary)
                        .padding(.top, 10)
                        .padding(.leading, 6)
                }
                TextEditor(text: $text)
                    .frame(minHeight: 220)
                    .scrollContentBackground(.hidden)
                    .padding(4)
            }
            .padding(8)
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
        }
    }

    private var actions: some View {
        HStack(spacing: 12) {
            Button {
                Task { await submit() }
            } label: {
                if isLoading {
                    ProgressView().tint(.white)
                } else {
                    Text("Сделать конспект")
                }
            }
            .buttonStyle(.borderedProminent)
            .disabled(isLoading)

            Button("Пример") {
                text = sample
                result = nil
                errorMessage = nil
            }
            .buttonStyle(.bordered)

            Spacer()
        }
    }

    private func resultView(_ data: BriefResponse) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            Divider()
            HStack {
                Text(data.model).font(.caption).foregroundStyle(.secondary)
                Text(data.cached ? "из кэша" : "новый запрос")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
                if let elapsed {
                    Text(String(format: "%.1f с", elapsed))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            Text(data.title).font(.title2.weight(.semibold))
            Text(data.summary).font(.body)
            VStack(alignment: .leading, spacing: 8) {
                Text("Тезисы").font(.headline)
                ForEach(Array(data.bullets.enumerated()), id: \.offset) { _, line in
                    Text("• \(line)")
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                Text("Действия").font(.headline)
                ForEach(Array(data.actions.enumerated()), id: \.offset) { index, line in
                    Text("\(index + 1). \(line)")
                }
            }
        }
    }

    private func submit() async {
        errorMessage = nil
        result = nil
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard clean.count >= 200 else {
            errorMessage = "Нужно минимум 200 символов."
            return
        }
        isLoading = true
        let started = Date()
        do {
            result = try await client.brief(text: clean)
            elapsed = Date().timeIntervalSince(started)
        } catch {
            errorMessage = error.localizedDescription
        }
        isLoading = false
    }
}

#Preview {
    ContentView()
}
