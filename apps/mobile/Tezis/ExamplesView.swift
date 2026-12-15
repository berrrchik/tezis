import SwiftUI

struct ExamplesView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    private let items = ExamplesData.all

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        Text("Три примера обработки")
                            .font(.system(size: 13))
                            .foregroundStyle(Theme.muted(scheme))
                        ForEach(items) { item in
                            card(item).id(item.id)
                        }
                    }
                    .padding(16)
                }
                .background(Theme.bg(scheme).ignoresSafeArea())
                .task {
                    if ProcessInfo.processInfo.arguments.contains("--autoscroll") {
                        await autoScroll(proxy)
                    }
                }
            }
            .navigationTitle("Три примера")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.surface(scheme), for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .tint(Theme.accent(scheme))
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Готово") { dismiss() }
                }
            }
        }
    }

    private func card(_ item: LoadedExample) -> some View {
        let data = item.response
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text("Пример \(item.id + 1) · \(item.label)")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.text(scheme))
                Spacer()
                Text(data.model)
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted(scheme))
            }
            Text("«\(String(item.input.prefix(120)))…»")
                .font(.system(size: 13))
                .foregroundStyle(Theme.muted(scheme))
            Text(data.title)
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(Theme.text(scheme))
            Text("Резюме: \(data.summary)")
                .font(.system(size: 15))
                .foregroundStyle(Theme.secondary(scheme))
            Text("Тезисы: " + data.bullets.enumerated().map { "\($0.offset + 1)) \($0.element)" }.joined(separator: " "))
                .font(.system(size: 14))
                .foregroundStyle(Theme.text(scheme))
            Text("Действия: " + data.actions.enumerated().map { "\($0.offset + 1)) \($0.element)" }.joined(separator: " "))
                .font(.system(size: 14))
                .foregroundStyle(Theme.text(scheme))
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface(scheme), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.border(scheme)))
    }

    private func autoScroll(_ proxy: ScrollViewProxy) async {
        guard items.count == 3 else { return }
        try? await Task.sleep(nanoseconds: 1_200_000_000)
        for index in 0..<3 {
            withAnimation(.easeInOut(duration: 0.6)) {
                proxy.scrollTo(index, anchor: .top)
            }
            try? await Task.sleep(nanoseconds: 2_600_000_000)
        }
    }
}
