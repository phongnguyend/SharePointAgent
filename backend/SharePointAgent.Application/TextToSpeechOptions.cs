namespace SharePointAgent.Application;

public sealed class TextToSpeechOptions
{
    public ModelOptions Kokoro { get; set; } = new();

    public ModelOptions KittenTTS { get; set; } = new();

    public sealed class ModelOptions
    {
        public string Endpoint { get; set; } = "";

        public string ApiKey { get; set; } = "";
    }
}
