import SwiftUI

struct ContentView: View {
    @Environment(\.colorScheme) private var scheme
    @State private var text = ""
    @State private var result: BriefResponse?
    @State private var errorMessage: String?
    @State private var isLoading = false
    @State private var server = "проверка…"
    @State private var elapsed: Double?
    @State private var showExamples = false
    @State private var showAssistant = false

    private let client = APIClient()

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    header
                    editor
                    if let errorMessage {
                        Text(errorMessage)
                            .font(.system(size: 14))
                            .foregroundStyle(Theme.danger(scheme))
                            .padding(.vertical, 8)
                            .padding(.horizontal, 12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Theme.raised(scheme))
                    }
                    if let result {
                        resultView(result)
                    }
                }
                .padding(16)
            }
            .background(Theme.bg(scheme).ignoresSafeArea())
            .navigationTitle("Тезис")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.surface(scheme), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .tint(Theme.accent(scheme))
            .task {
                server = await client.health()
                if ProcessInfo.processInfo.arguments.contains("--assistant") {
                    showAssistant = true
                } else if ProcessInfo.processInfo.arguments.contains("--demo3") {
                    showExamples = true
                } else if ProcessInfo.processInfo.arguments.contains("--demo") {
                    text = SampleData.all[1].text
                    await submit()
                }
            }
            .sheet(isPresented: $showExamples) { ExamplesView() }
            .sheet(isPresented: $showAssistant) { AssistantView() }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("AI-конспект")
                .font(.system(size: 12, weight: .medium))
                .textCase(.uppercase)
                .foregroundStyle(Theme.muted(scheme))
            Text("Тезис")
                .font(.system(size: 38, weight: .medium))
                .foregroundStyle(Theme.text(scheme))
            Text("Вставьте текст — получите резюме, три тезиса и три действия.")
                .font(.system(size: 16))
                .foregroundStyle(Theme.secondary(scheme))
            Text("Сервер: \(server)")
                .font(.system(size: 13))
                .foregroundStyle(Theme.muted(scheme))
            Button {
                showAssistant = true
            } label: {
                Text("Помощник: спросить о конспектах →")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(Theme.accent(scheme))
            }
        }
        .padding(.bottom, 8)
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Текст")
                    .font(.system(size: 20, weight: .semibold))
                    .foregroundStyle(Theme.text(scheme))
                Spacer()
                Text("\(text.trimmingCharacters(in: .whitespacesAndNewlines).count) / 6000")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted(scheme))
            }
            Text("Что законспектировать")
                .font(.system(size: 13))
                .foregroundStyle(Theme.muted(scheme))
            ZStack(alignment: .topLeading) {
                if text.isEmpty {
                    Text("От 200 до 6000 символов")
                        .font(.system(size: 16))
                        .foregroundStyle(Theme.muted(scheme))
                        .padding(.top, 10)
                        .padding(.leading, 8)
                }
                TextEditor(text: $text)
                    .font(.system(size: 16))
                    .foregroundStyle(Theme.text(scheme))
                    .frame(minHeight: 200)
                    .scrollContentBackground(.hidden)
                    .padding(4)
            }
            .background(Theme.bg(scheme), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Theme.border(scheme)))

            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("Примеры")
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.muted(scheme))
                    Spacer()
                    Button("Все три →") { showExamples = true }
                        .font(.system(size: 13))
                }
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Array(SampleData.all.enumerated()), id: \.offset) { _, item in
                            Button(item.title) {
                                text = item.text
                                result = nil
                                errorMessage = nil
                            }
                            .font(.system(size: 14))
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                        }
                    }
                }
            }

            Button {
                Task { await submit() }
            } label: {
                HStack(spacing: 8) {
                    if isLoading {
                        ProgressView().tint(Theme.accentText(scheme))
                    }
                    Text("Сделать конспект")
                        .font(.system(size: 16, weight: .medium))
                }
                .foregroundStyle(Theme.accentText(scheme))
                .frame(maxWidth: .infinity, minHeight: 40)
                .background(Theme.accent(scheme), in: RoundedRectangle(cornerRadius: 8))
            }
            .disabled(isLoading)
            .opacity(isLoading ? 0.5 : 1)
        }
        .padding(24)
        .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.border(scheme)))
    }

    private func resultView(_ data: BriefResponse) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Результат")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted(scheme))
                Spacer()
                Text(data.model)
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted(scheme))
                Text(data.cached ? "из кэша" : "новый запрос")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted(scheme))
                if let elapsed {
                    Text(String(format: "%.1f с", elapsed))
                        .font(.system(size: 13))
                        .foregroundStyle(Theme.muted(scheme))
                }
            }
            Text(data.title)
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(Theme.text(scheme))
            Text(data.summary)
                .font(.system(size: 16))
                .foregroundStyle(Theme.text(scheme))
            VStack(alignment: .leading, spacing: 8) {
                Text("Тезисы")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.text(scheme))
                ForEach(Array(data.bullets.enumerated()), id: \.offset) { _, line in
                    Text("• \(line)")
                        .font(.system(size: 15))
                        .foregroundStyle(Theme.text(scheme))
                }
            }
            VStack(alignment: .leading, spacing: 8) {
                Text("Действия")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.text(scheme))
                ForEach(Array(data.actions.enumerated()), id: \.offset) { index, line in
                    Text("\(index + 1). \(line)")
                        .font(.system(size: 15))
                        .foregroundStyle(Theme.text(scheme))
                }
            }
        }
        .padding(24)
        .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.border(scheme)))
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
