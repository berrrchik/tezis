import SwiftUI

struct ContentView: View {
    @State private var text = ""
    @State private var result: BriefResponse?
    @State private var errorMessage: String?
    @State private var isLoading = false
    @State private var server = "проверка…"
    @State private var elapsed: Double?

    private let client = APIClient()
    private let samples: [(title: String, text: String)] = [
        ("Локальные LLM", "Локальная модель работает на устройстве пользователя и не отправляет данные внешнему провайдеру. Память считается как число параметров, умноженное на размер числа: FP16 — два байта, INT8 — один байт, INT4 — примерно половина байта. Квантование уменьшает память, но может терять точность. Контекст тоже занимает память: чем длиннее промпт, тем больше нужно места под KV-кэш и тем медленнее обработка. Для проверки гипотез нужен одинаковый набор вопросов, одинаковая температура и несколько повторов. Нельзя сравнивать модели по одному удачному ответу."),
        ("Пайплайн и метрики", "Пилот агентного пайплайна начинается с baseline: как задача выполняется сейчас, сколько времени занимает и где нужен человек. Затем выбирается golden set из десяти похожих задач с известными дефектами. На пилоте сравниваются precision, recall, время до первого результата и стоимость принятой задачи. Если качество не хуже, а стоимость ниже, пайплайн масштабируют; если нет — дорабатывают или останавливают. Главное — не делать метрику целью: она лишь косвенный показатель."),
        ("RAG и цитаты", "Поиск по документам начинается с нарезки на чанки: слишком крупные теряют точность, слишком мелкие рвут смысл. Затем вопрос и чанки превращаются в векторы, а к результатам добавляется лексический поиск по точным именам. Гибридная выдача объединяет оба списка и отдаёт top-4. Модель отвечает только по найденному контексту, указывает источники и цитаты, а на слабом контексте говорит «не знаю». Проверка цитат и отказ важнее красивого ответа.")
    ]

    var body: some View {
        NavigationStack {

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    header
                    editor
                    examples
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
            .tint(Color(red: 0.357, green: 0.247, blue: 0.541))
            .task {
                server = await client.health()
                if ProcessInfo.processInfo.arguments.contains("--demo") {
                    text = samples[1].text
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

    private var examples: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Примеры").font(.caption).foregroundStyle(.secondary)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(Array(samples.enumerated()), id: \.offset) { _, item in
                        Button(item.title) {
                            text = item.text
                            result = nil
                            errorMessage = nil
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }
                }
            }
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
                text = samples[1].text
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
