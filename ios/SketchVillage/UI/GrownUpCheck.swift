import SwiftUI

/// Keep sensitive actions behind a deliberate pause, even when a sheet is opened again.
struct GrownUpCheck: View {
    let reason: String
    let cancel: () -> Void
    let proceed: () -> Void
    @State private var left = Int.random(in: 3...9)
    @State private var right = Int.random(in: 3...9)
    @State private var answer = ""
    @State private var wrong = false

    var body: some View {
        VStack(spacing: 16) {
            Text("Grown-ups only").font(SV.font(23, .heavy)).foregroundStyle(SV.berry)
            Text("To \(reason), what is \(left) × \(right)?").font(SV.font(17))
                .multilineTextAlignment(.center)
            TextField("Answer", text: $answer).keyboardType(.numberPad).textFieldStyle(.roundedBorder)
            if wrong { Text("Try again").foregroundStyle(.red) }
            HStack(spacing: 24) {
                Button("Cancel", action: cancel)
                Button("Continue") {
                    guard Int(answer) == left * right else { wrong = true; return }
                    proceed()
                }.buttonStyle(.borderedProminent).tint(SV.pine)
            }
        }
        .padding(24).frame(maxWidth: 380)
    }
}

struct GrownUpSheet<Content: View>: View {
    let reason: String
    @ViewBuilder var content: () -> Content
    @State private var passed = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if passed {
            content()
        } else {
            ScrollView { GrownUpCheck(reason: reason, cancel: { dismiss() }, proceed: { passed = true }) }
        }
    }
}
