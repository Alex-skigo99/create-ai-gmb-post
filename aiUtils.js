import OpenAI from "openai";
import layerUtils from "/opt/nodejs/utils.js";

class AiUtils {
    static async getOpenAiClient() {
        if (!this.openai) {
            const apiKey = await layerUtils.getOpenAiApiKey();
            this.openai = new OpenAI({ apiKey });
        }
        return this.openai;
    }

    static async generateResponse(prompt) {
        try {
            const openai = await this.getOpenAiClient();
            const response = await openai.chat.completions.create({
                model: "gpt-4o-mini",
                messages: [{ role: "user", content: prompt }],
                temperature: 0.2,
            });
            return response;
        } catch (error) {
            console.error("Error generating response:", error);
            throw error;
        }
    }

    static async getPostText(
        business_name,
        primary_category = "",
        additional_categories = [],
        gmbDescription = "",
        topic = "",
        description = ""
    ) {
        let prompt = `Generate an engaging Google My Business post that will attract customers for the following business:

            Business Name: ${business_name}
            Category: ${primary_category}
        `;

        if (additional_categories && additional_categories.length > 0) {
            prompt += `
            Additional Categories: ${additional_categories.join(", ")}`;
        }

        if (gmbDescription) {
            prompt += `
            Business Description: ${gmbDescription}`;
        }

        if (topic) {
            prompt += `
            The topic of the post: ${topic}`;
        }

        if (description && description.trim()) {
            prompt += `
    Context for the post (provided by the business owner):
    ${description.trim()}
    `;
        }

        prompt += "Ensure the post is concise, engaging, and relevant to the business. Your response should ONLY be the post text, with no wrapper text or formatting.";

        console.log("prompt: ", prompt);
        const aiResponse = await this.generateResponse(prompt);

        return aiResponse.choices[0].message.content.trim();
    }
}

export default AiUtils;
